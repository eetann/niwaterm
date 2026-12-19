//! `RenderState`から描画用の画面（`Frame`）を読み出す。

use std::ffi::{c_int, c_void};

use super::ffi;

pub type Rgb = ffi::ColorRgb;

/// ビューポートに見えている画面。
#[derive(Debug, Clone, Default)]
pub struct Frame {
    pub cols: u16,
    pub rows: u16,
    /// ビューポートの行。上から順
    pub lines: Vec<Line>,
    pub cursor: Cursor,
    /// 既定の文字色・背景色（OSC 10・OSC 11で変わる）
    pub foreground: Rgb,
    pub background: Rgb,
    /// OSC 12で指定されたカーソルの色
    pub cursor_color: Option<Rgb>,
}

#[derive(Debug, Clone, Default)]
pub struct Line {
    /// 直前の`Terminal::frame`で読み直した行か
    pub dirty: bool,
    /// 行の文字を全セルぶんつないだもの。各セルの文字は`Cell::text`の範囲
    pub text: String,
    /// 桁ごとのセル。全角文字は`Wide`のセルと、続く`SpacerTail`のセルの2つになる
    pub cells: Vec<Cell>,
}

impl Line {
    /// セルの文字（グラフェムクラスタ）。空のセルは空文字列
    pub fn cell_text(&self, cell: &Cell) -> &str {
        &self.text[cell.text.0 as usize..cell.text.1 as usize]
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Cell {
    /// `Line::text`の中のバイト範囲（始まり, 終わり）
    pub text: (u32, u32),
    pub width: CellWidth,
    /// 文字色。Noneなら既定の文字色。太字を明るい色にする処理はしていない
    pub fg: Option<Rgb>,
    /// 背景色。Noneなら既定の背景色
    pub bg: Option<Rgb>,
    pub style: CellStyle,
    /// OSC 8のハイパーリンク
    pub hyperlink: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum CellWidth {
    #[default]
    Narrow,
    /// 2桁ぶんの文字の左半分（文字はこちらに入る）
    Wide,
    /// 2桁ぶんの文字の右半分（文字は持たない）
    SpacerTail,
    /// 行末に入りきらなかった2桁ぶんの文字のため空けたセル（文字は次の行の先頭）
    SpacerHead,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CellStyle {
    pub bold: bool,
    pub italic: bool,
    pub faint: bool,
    pub blink: bool,
    pub inverse: bool,
    pub invisible: bool,
    pub strikethrough: bool,
    pub overline: bool,
    /// 下線の種類（0=なし、1=一重、2=二重、3=波線、4=点線、5=破線）
    pub underline: u8,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Cursor {
    /// ビューポート内の位置（桁, 行）。スクロールして見えていなければNone
    pub position: Option<(u16, u16)>,
    /// DECTCEMで表示されているか
    pub visible: bool,
    pub blinking: bool,
    /// 2桁ぶんの文字の右半分の上にいる
    pub wide_tail: bool,
    pub shape: CursorShape,
}

/// DECSCUSRで指定されたカーソルの形。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum CursorShape {
    Bar,
    #[default]
    Block,
    Underline,
    BlockHollow,
}

/// `RenderState`と、行・セルを辿るための入れ物。`Frame`を保持し、変わった行だけ読み直す。
pub(super) struct Renderer {
    api: &'static ffi::Api,
    state: ffi::RenderState,
    rows: ffi::RowIterator,
    cells: ffi::RowCells,
    pub frame: Frame,
    /// グラフェムクラスタのUTF-8を受ける作業領域
    scratch: Vec<u8>,
}

// SAFETY: `Terminal`と同じく、所有者の`&mut`を通してしか触らない
unsafe impl Send for Renderer {}

impl Renderer {
    pub fn new(api: &'static ffi::Api) -> Result<Self, String> {
        let mut state: ffi::RenderState = std::ptr::null_mut();
        let mut rows: ffi::RowIterator = std::ptr::null_mut();
        let mut cells: ffi::RowCells = std::ptr::null_mut();
        unsafe {
            if (api.ghostty_render_state_new)(std::ptr::null(), &mut state) != ffi::SUCCESS {
                return Err("ghostty_render_state_new failed".into());
            }
            if (api.ghostty_render_state_row_iterator_new)(std::ptr::null(), &mut rows)
                != ffi::SUCCESS
            {
                (api.ghostty_render_state_free)(state);
                return Err("ghostty_render_state_row_iterator_new failed".into());
            }
            if (api.ghostty_render_state_row_cells_new)(std::ptr::null(), &mut cells)
                != ffi::SUCCESS
            {
                (api.ghostty_render_state_row_iterator_free)(rows);
                (api.ghostty_render_state_free)(state);
                return Err("ghostty_render_state_row_cells_new failed".into());
            }
        }
        Ok(Self {
            api,
            state,
            rows,
            cells,
            frame: Frame::default(),
            scratch: vec![0; 64],
        })
    }

    pub fn free(&mut self) {
        unsafe {
            (self.api.ghostty_render_state_row_cells_free)(self.cells);
            (self.api.ghostty_render_state_row_iterator_free)(self.rows);
            (self.api.ghostty_render_state_free)(self.state);
        }
        self.cells = std::ptr::null_mut();
        self.rows = std::ptr::null_mut();
        self.state = std::ptr::null_mut();
    }

    fn get<T>(&self, data: c_int, out: &mut T) -> bool {
        let rc = unsafe {
            (self.api.ghostty_render_state_get)(self.state, data, (out as *mut T).cast())
        };
        rc == ffi::SUCCESS
    }

    /// 端末の今の画面を取り込み、変わった行を`frame`へ読み直す。
    pub fn update(&mut self, term: ffi::Terminal) {
        let api = self.api;
        if unsafe { (api.ghostty_render_state_update)(self.state, term) } != ffi::SUCCESS {
            return;
        }
        let mut dirty: c_int = ffi::RS_DIRTY_FULL;
        self.get(ffi::RS_DATA_DIRTY, &mut dirty);

        let mut cols: u16 = 0;
        let mut rows: u16 = 0;
        unsafe {
            (api.ghostty_terminal_get)(term, ffi::DATA_COLS, (&raw mut cols).cast());
        }
        self.get(ffi::RS_DATA_ROWS, &mut rows);
        let resized = cols != self.frame.cols || usize::from(rows) != self.frame.lines.len();
        if resized {
            self.frame.cols = cols;
            self.frame.rows = rows;
            self.frame
                .lines
                .resize_with(usize::from(rows), Line::default);
            dirty = ffi::RS_DIRTY_FULL;
        }

        self.read_cursor_and_colors();

        for line in &mut self.frame.lines {
            line.dirty = false;
        }
        if dirty != ffi::RS_DIRTY_FALSE {
            self.read_rows(term, dirty == ffi::RS_DIRTY_FULL);
        }
        unsafe { (api.ghostty_render_state_clean)(self.state) };
    }

    fn read_cursor_and_colors(&mut self) {
        let mut cursor = ffi::RenderCursor {
            size: size_of::<ffi::RenderCursor>(),
            viewport_has_value: false,
            viewport_x: 0,
            viewport_y: 0,
            wide_tail: false,
            visible: false,
            blinking: false,
            password_input: false,
            visual_style: 1,
        };
        if self.get(ffi::RS_DATA_CURSOR, &mut cursor) {
            self.frame.cursor = Cursor {
                position: cursor
                    .viewport_has_value
                    .then_some((cursor.viewport_x, cursor.viewport_y)),
                visible: cursor.visible,
                blinking: cursor.blinking,
                wide_tail: cursor.viewport_has_value && cursor.wide_tail,
                shape: match cursor.visual_style {
                    0 => CursorShape::Bar,
                    2 => CursorShape::Underline,
                    3 => CursorShape::BlockHollow,
                    _ => CursorShape::Block,
                },
            };
        }

        let mut colors = ffi::RenderColors {
            size: size_of::<ffi::RenderColors>(),
            background: Rgb::default(),
            foreground: Rgb::default(),
            cursor: Rgb::default(),
            cursor_has_value: false,
            palette: [Rgb::default(); 256],
        };
        if self.get(ffi::RS_DATA_COLORS, &mut colors) {
            self.frame.foreground = colors.foreground;
            self.frame.background = colors.background;
            self.frame.cursor_color = colors.cursor_has_value.then_some(colors.cursor);
        }
    }

    fn read_rows(&mut self, term: ffi::Terminal, full: bool) {
        let api = self.api;
        // 作っておいた入れ物（ハンドル）を渡すと、その中身がこの画面の行で埋まる
        let mut rows = self.rows;
        if !self.get(ffi::RS_DATA_ROW_ITERATOR, &mut rows) {
            return;
        }
        let mut y = 0usize;
        while unsafe { (api.ghostty_render_state_row_iterator_next)(self.rows) } {
            if y >= self.frame.lines.len() {
                break;
            }
            let mut row_dirty = true;
            if !full {
                unsafe {
                    (api.ghostty_render_state_row_get)(
                        self.rows,
                        ffi::RS_ROW_DATA_DIRTY,
                        (&raw mut row_dirty).cast(),
                    );
                }
            }
            if row_dirty {
                let mut cells = self.cells;
                let ok = unsafe {
                    (api.ghostty_render_state_row_get)(
                        self.rows,
                        ffi::RS_ROW_DATA_CELLS,
                        (&raw mut cells).cast(),
                    )
                } == ffi::SUCCESS;
                if ok {
                    let mut line = std::mem::take(&mut self.frame.lines[y]);
                    self.read_line(term, y as u32, &mut line);
                    line.dirty = true;
                    self.frame.lines[y] = line;
                }
            }
            y += 1;
        }
    }

    fn read_line(&mut self, term: ffi::Terminal, y: u32, line: &mut Line) {
        let api = self.api;
        line.text.clear();
        line.cells.clear();
        let mut x: u16 = 0;
        while unsafe { (api.ghostty_render_state_row_cells_next)(self.cells) } {
            let mut raw: ffi::Cell = 0;
            self.cell_get(ffi::RS_CELLS_DATA_RAW, &mut raw);

            let start = line.text.len() as u32;
            self.read_graphemes(&mut line.text);
            let end = line.text.len() as u32;

            let mut wide: c_int = ffi::CELL_WIDE_NARROW;
            unsafe { (api.ghostty_cell_get)(raw, ffi::CELL_DATA_WIDE, (&raw mut wide).cast()) };

            let mut fg = Rgb::default();
            let fg = self
                .cell_get(ffi::RS_CELLS_DATA_FG_COLOR, &mut fg)
                .then_some(fg);
            let mut bg = Rgb::default();
            let bg = self
                .cell_get(ffi::RS_CELLS_DATA_BG_COLOR, &mut bg)
                .then_some(bg);

            let mut has_styling = false;
            self.cell_get(ffi::RS_CELLS_DATA_HAS_STYLING, &mut has_styling);
            let style = if has_styling {
                let mut s = ffi::Style::empty();
                if self.cell_get(ffi::RS_CELLS_DATA_STYLE, &mut s) {
                    CellStyle {
                        bold: s.bold,
                        italic: s.italic,
                        faint: s.faint,
                        blink: s.blink,
                        inverse: s.inverse,
                        invisible: s.invisible,
                        strikethrough: s.strikethrough,
                        overline: s.overline,
                        underline: s.underline.clamp(0, u8::MAX as c_int) as u8,
                    }
                } else {
                    CellStyle::default()
                }
            } else {
                CellStyle::default()
            };

            let mut has_link = false;
            unsafe {
                (api.ghostty_cell_get)(
                    raw,
                    ffi::CELL_DATA_HAS_HYPERLINK,
                    (&raw mut has_link).cast(),
                )
            };
            let hyperlink = if has_link {
                self.hyperlink(term, x, y)
            } else {
                None
            };

            line.cells.push(Cell {
                text: (start, end),
                width: match wide {
                    ffi::CELL_WIDE_WIDE => CellWidth::Wide,
                    ffi::CELL_WIDE_SPACER_TAIL => CellWidth::SpacerTail,
                    ffi::CELL_WIDE_SPACER_HEAD => CellWidth::SpacerHead,
                    _ => CellWidth::Narrow,
                },
                fg,
                bg,
                style,
                hyperlink,
            });
            x = x.saturating_add(1);
        }
    }

    fn cell_get<T>(&self, data: c_int, out: &mut T) -> bool {
        let rc = unsafe {
            (self.api.ghostty_render_state_row_cells_get)(
                self.cells,
                data,
                (out as *mut T).cast::<c_void>(),
            )
        };
        rc == ffi::SUCCESS
    }

    /// セルのグラフェムクラスタをUTF-8で`out`へ足す。
    fn read_graphemes(&mut self, out: &mut String) {
        loop {
            let mut buf = ffi::GBuffer {
                ptr: self.scratch.as_mut_ptr(),
                cap: self.scratch.len(),
                len: 0,
            };
            let rc = unsafe {
                (self.api.ghostty_render_state_row_cells_get)(
                    self.cells,
                    ffi::RS_CELLS_DATA_GRAPHEMES_UTF8,
                    (&raw mut buf).cast(),
                )
            };
            match rc {
                ffi::SUCCESS => {
                    out.push_str(&String::from_utf8_lossy(&self.scratch[..buf.len]));
                    return;
                }
                ffi::OUT_OF_SPACE if buf.len > self.scratch.len() => {
                    self.scratch.resize(buf.len, 0);
                }
                _ => return,
            }
        }
    }

    /// OSC 8のURIは`RenderState`に入らないため、端末のビューポートの同じセルから引く
    fn hyperlink(&self, term: ffi::Terminal, x: u16, y: u32) -> Option<String> {
        let api = self.api;
        let mut grid_ref = ffi::GridRef::empty();
        let point = ffi::Point::new(ffi::POINT_VIEWPORT, x, y);
        if unsafe { (api.ghostty_terminal_grid_ref)(term, point, &mut grid_ref) } != ffi::SUCCESS {
            return None;
        }
        let mut buf = vec![0u8; 256];
        loop {
            let mut len = 0usize;
            let rc = unsafe {
                (api.ghostty_grid_ref_hyperlink_uri)(
                    &grid_ref,
                    buf.as_mut_ptr(),
                    buf.len(),
                    &mut len,
                )
            };
            match rc {
                ffi::SUCCESS if len > 0 => {
                    buf.truncate(len);
                    return Some(String::from_utf8_lossy(&buf).into_owned());
                }
                ffi::OUT_OF_SPACE if len > buf.len() => buf.resize(len, 0),
                _ => return None,
            }
        }
    }
}
