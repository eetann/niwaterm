//! スクロールバックを含む任意の行を、セルごとに読み出す。
//!
//! `RenderState`はビューポートの行しか持たないため、ビューポートの外の行を描く側
//! （行を仮想化リストで並べるnshの`Terminal`）向けに、端末から1セルずつ引く。
//! libghostty-vtはこの引き方を描画ループ向けではないとしているので、呼び出し側で結果を持っておく。

use std::ffi::c_int;

use super::frame::{CellStyle, CellWidth, Rgb};
use super::{Terminal, ffi};

/// 色の指定。パレットの番号はパレットを引かずにそのまま返す
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Color {
    Palette(u8),
    Rgb(Rgb),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HistoryCell {
    pub text: String,
    pub width: CellWidth,
    pub fg: Option<Color>,
    pub bg: Option<Color>,
    pub style: CellStyle,
}

fn style_color(c: ffi::StyleColor) -> Option<Color> {
    let bytes = c.value.to_le_bytes();
    match c.tag {
        ffi::STYLE_COLOR_PALETTE => Some(Color::Palette(bytes[0])),
        ffi::STYLE_COLOR_RGB => Some(Color::Rgb(Rgb {
            r: bytes[0],
            g: bytes[1],
            b: bytes[2],
        })),
        _ => None,
    }
}

impl Terminal {
    /// 履歴座標の行のセル。引けなければ空
    pub fn history_line(&self, row: u64) -> Vec<HistoryCell> {
        let hidden = self.hidden_rows(&self.scrollbar_raw());
        let (cols, _) = self.size();
        let mut cells = Vec::with_capacity(usize::from(cols));
        let mut codepoints = vec![0u32; 8];
        for x in 0..cols {
            let Some(grid_ref) = self.grid_ref(ffi::POINT_SCREEN, x, row + hidden) else {
                break;
            };
            cells.push(self.history_cell(&grid_ref, &mut codepoints));
        }
        cells
    }

    fn history_cell(&self, grid_ref: &ffi::GridRef, codepoints: &mut Vec<u32>) -> HistoryCell {
        let api = self.api;
        let mut raw: ffi::Cell = 0;
        unsafe { (api.ghostty_grid_ref_cell)(grid_ref, &mut raw) };
        let cell_get = |data: c_int, out: *mut std::ffi::c_void| unsafe {
            (api.ghostty_cell_get)(raw, data, out) == ffi::SUCCESS
        };

        let text = loop {
            let mut len = 0usize;
            let rc = unsafe {
                (api.ghostty_grid_ref_graphemes)(
                    grid_ref,
                    codepoints.as_mut_ptr(),
                    codepoints.len(),
                    &mut len,
                )
            };
            match rc {
                ffi::SUCCESS => {
                    break codepoints[..len]
                        .iter()
                        .filter_map(|&c| char::from_u32(c))
                        .collect::<String>();
                }
                ffi::OUT_OF_SPACE if len > codepoints.len() => codepoints.resize(len, 0),
                _ => break String::new(),
            }
        };

        let mut wide: c_int = ffi::CELL_WIDE_NARROW;
        cell_get(ffi::CELL_DATA_WIDE, (&raw mut wide).cast());
        let width = match wide {
            ffi::CELL_WIDE_WIDE => CellWidth::Wide,
            ffi::CELL_WIDE_SPACER_TAIL => CellWidth::SpacerTail,
            ffi::CELL_WIDE_SPACER_HEAD => CellWidth::SpacerHead,
            _ => CellWidth::Narrow,
        };

        let mut s = ffi::Style::empty();
        let has_style = unsafe { (api.ghostty_grid_ref_style)(grid_ref, &mut s) } == ffi::SUCCESS;
        let (fg, mut bg, style) = if has_style {
            (
                style_color(s.fg_color),
                style_color(s.bg_color),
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
                },
            )
        } else {
            (None, None, CellStyle::default())
        };

        // 背景色だけを持つセル（`ESC[41m ESC[K`で消した範囲など）は、スタイルではなく中身に色が入る
        let mut tag: c_int = 0;
        cell_get(ffi::CELL_DATA_CONTENT_TAG, (&raw mut tag).cast());
        match tag {
            ffi::CELL_CONTENT_BG_COLOR_PALETTE => {
                let mut index: u8 = 0;
                if cell_get(ffi::CELL_DATA_COLOR_PALETTE, (&raw mut index).cast()) {
                    bg = Some(Color::Palette(index));
                }
            }
            ffi::CELL_CONTENT_BG_COLOR_RGB => {
                let mut rgb = Rgb::default();
                if cell_get(ffi::CELL_DATA_COLOR_RGB, (&raw mut rgb).cast()) {
                    bg = Some(Color::Rgb(rgb));
                }
            }
            _ => {}
        }
        HistoryCell {
            text,
            width,
            fg,
            bg,
            style,
        }
    }
}
