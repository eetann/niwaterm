//! ターミナル1枚の部品。PTYの出力をlibghostty-vtのエミュレータ（`vt`）へ流し、ビューポートの`Frame`を
//! Canvasへ自前で描く（`paint`）。nsh-baseの`Terminal`は行をテキストとして並べるため、ZWJ連結の
//! 絵文字・行の高さいっぱいの罫線とブロック要素・テーマの色・カーソルの形を満たせない。
//!
//! 文字の入力はIMEのため、カーソルの位置に置いた見えないテキスト欄で受ける。

mod keys;
mod mouse;
mod paint;
mod scrollbar;
mod selection;

use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    rc::Rc,
    sync::{Arc, Mutex},
};

use nsh_core::{element::input, keymap::When, prelude::*};

use crate::pty::{self, Pty, PtyCommand, PtyEvent, PtySize};
use crate::vt::{self, Scroll};
use selection::{Pos, Unit};

/// The props of [`TerminalPane`].
#[derive(Debug, Clone, PartialEq, Props)]
pub struct TerminalPaneProps {
    /// 起動するコマンドライン（空白区切り）。省略時はOSの既定のシェル
    pub command: Prop<Option<SharedString>>,
    /// フォントの大きさ（ポイント）。省略時は13
    pub font_size: Prop<Option<f32>>,
    /// 行の高さ（ポイント）。省略時はフォントの大きさに合わせて決める（13のとき18）
    pub line_height: Prop<Option<f32>>,
}

#[cfg(windows)]
const FONT_FAMILY: &str = "Cascadia Mono";
#[cfg(not(windows))]
const FONT_FAMILY: &str = "Menlo";
const FONT_SIZE: f32 = 13.0;
/// 行の高さを省略したときの、フォントの大きさに対する比
const LINE_HEIGHT_RATIO: f32 = 18.0 / 13.0;

/// フォントから測ったセルの寸法（ポイント）
#[derive(Debug, Clone, Copy, PartialEq)]
struct Dims {
    font_size: f32,
    cw: f32,
    lh: f32,
    glyph_height: f32,
}

impl Dims {
    fn measure(font_size: Option<f32>, line_height: Option<f32>) -> Self {
        let font_size = font_size.filter(|s| *s > 0.0).unwrap_or(FONT_SIZE);
        let font = paint::font_css(font_size, false, false);
        let metrics = text_metrics(&font, "│");
        Self {
            font_size,
            cw: measure_text(&font, "0000000000").0 / 10.0,
            lh: line_height
                .filter(|h| *h > 0.0)
                .unwrap_or((font_size * LINE_HEIGHT_RATIO).round()),
            glyph_height: (metrics.ascent + metrics.descent).0,
        }
    }

    /// 部品の大きさに入る桁数・行数と、報告に使うセルの寸法。右端はスクロールバーに空けておく
    fn grid(&self, (w, h): (f32, f32)) -> (u16, u16, vt::CellSize) {
        let cols = (((w - scrollbar::WIDTH) / self.cw).floor() as u16).max(1);
        let rows = ((h / self.lh).floor() as u16).max(1);
        // ピクセル単位の報告（SGR-Pixels・XTWINOPS）はポイントで答える
        let cell = vt::CellSize {
            width: self.cw.round() as u32,
            height: self.lh.round() as u32,
        };
        (cols, rows, cell)
    }
}
const SCROLLBACK: u64 = 10_000;
/// libghostty-vtのコールバックから受け取った出来事を、`write`の後でまとめて処理するための入れ物
type EventQueue = Arc<Mutex<Vec<vt::Event>>>;

fn new_terminal(cols: u16, rows: u16) -> Result<(vt::Terminal, EventQueue), String> {
    let queue: EventQueue = Arc::default();
    let sink = queue.clone();
    let term = vt::Terminal::new(cols, rows, SCROLLBACK, move |e| {
        sink.lock().unwrap_or_else(|e| e.into_inner()).push(e);
    })?;
    Ok((term, queue))
}

fn take_events(queue: &EventQueue) -> Vec<vt::Event> {
    std::mem::take(&mut *queue.lock().unwrap_or_else(|e| e.into_inner()))
}

/// PTYを起動し、出力をUIのスレッドの`on_output`へ流す。
/// PTYの読み取りスレッドからはチャネルへ送るだけにし、UIのスレッドでまとめて受け取る
fn spawn_pty(
    command: Option<SharedString>,
    size: PtySize,
    mut on_output: impl FnMut(&[u8]) + 'static,
) -> Result<Pty, String> {
    let argv = pty::shell_command(command.as_deref(), cfg!(windows));
    let env = pty::build_env(
        std::env::vars_os(),
        &argv,
        "xterm-256color",
        &crate::ipc_server::cli_connection_env(),
        &pty::process_env_context(),
    );
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Vec<u8>>();
    let pty = Pty::spawn(
        PtyCommand {
            argv,
            cwd: None,
            env,
            size,
        },
        move |event| {
            if let PtyEvent::Output(data) = event {
                let _ = tx.send(data);
            }
        },
    )
    .map_err(|e| e.to_string())?;
    spawn(async move {
        while let Some(first) = rx.recv().await {
            // 溜まっている分をまとめて1回で流し込む
            let mut chunk = first;
            while let Ok(more) = rx.try_recv() {
                chunk.extend_from_slice(&more);
            }
            on_output(&chunk);
        }
    });
    Ok(pty)
}

struct Session {
    term: vt::Terminal,
    queue: EventQueue,
    pty: Option<Pty>,
    selection: Option<Selected>,
    drag: Option<Drag>,
    /// Kitty graphicsの画像のdata URI（画像のkeyごと）。画面から消えた画像は捨てる
    images: HashMap<u64, String>,
}

/// 選択範囲。両端は内容に付いて動く印なので、出力でスクロールバックが押し出されても
/// 同じ文字を指し続ける
struct Selected {
    start: vt::Anchor,
    end: vt::Anchor,
    rectangle: bool,
    /// 選んだときに代替スクリーンだったか。印は選んだときの画面に付くため、画面が
    /// 切り替わったら選択を見せない
    alternate: bool,
}

/// 選択のドラッグ中の状態
struct Drag {
    unit: Unit,
    /// 押した位置を単位に合わせて広げた範囲
    origin: (vt::Anchor, vt::Anchor),
    rectangle: bool,
}

impl Session {
    fn new(term: vt::Terminal, queue: EventQueue) -> Self {
        Self {
            term,
            queue,
            pty: None,
            selection: None,
            drag: None,
            images: HashMap::new(),
        }
    }

    /// ビューポート上のセル単位の位置（小数）を、画面内に収めた履歴座標にする
    fn history_pos(&self, (col, row): (f32, f32)) -> Pos {
        let (cols, rows) = self.term.size();
        let h = self.term.history();
        let x = (col.max(0.0) as u16).min(cols.saturating_sub(1));
        let y = (row.max(0.0) as u64).min(u64::from(rows).saturating_sub(1));
        (x, h.offset + y)
    }

    fn expand(&mut self, unit: Unit, at: Pos) -> (Pos, Pos) {
        let offset = self.term.history().offset;
        let cols = self.term.size().0;
        let frame = self.term.frame();
        let line =
            at.1.checked_sub(offset)
                .and_then(|y| frame.lines.get(y as usize));
        selection::expand(unit, at, line, cols)
    }

    fn anchors(&self, (start, end): (Pos, Pos)) -> Option<(vt::Anchor, vt::Anchor)> {
        Some((
            self.term.anchor(start.0, start.1)?,
            self.term.anchor(end.0, end.1)?,
        ))
    }

    /// 押した位置から選択を始める。1回のクリックではまだ何も選ばない
    fn start_selection(&mut self, at: (f32, f32), clicks: u32, rectangle: bool) {
        self.selection = None;
        let unit = if rectangle {
            Unit::Cell
        } else {
            Unit::from_clicks(clicks)
        };
        let pos = self.history_pos(at);
        let origin = self.expand(unit, pos);
        let Some(anchors) = self.anchors(origin) else {
            return;
        };
        self.drag = Some(Drag {
            unit,
            origin: anchors,
            rectangle,
        });
        if unit != Unit::Cell {
            self.set_selection(origin, false);
        }
    }

    fn extend_selection(&mut self, at: (f32, f32)) {
        let Some(drag) = &self.drag else {
            return;
        };
        let (unit, rectangle) = (drag.unit, drag.rectangle);
        let origin = (
            self.term.anchor_position(&drag.origin.0),
            self.term.anchor_position(&drag.origin.1),
        );
        let (Some(o0), Some(o1)) = origin else {
            self.drag = None;
            self.selection = None;
            return;
        };
        let pos = self.history_pos(at);
        let head = self.expand(unit, pos);
        self.set_selection(selection::span((o0, o1), head, rectangle), rectangle);
    }

    fn set_selection(&mut self, span: (Pos, Pos), rectangle: bool) {
        self.selection = self.anchors(span).map(|(start, end)| Selected {
            start,
            end,
            rectangle,
            alternate: self.term.alternate_screen(),
        });
    }

    /// 選択範囲の今の位置（履歴座標）と、矩形か。端の行が消えていたら選択も消えたものとする
    fn selection_span(&self) -> Option<((Pos, Pos), bool)> {
        let s = self.selection.as_ref()?;
        if s.alternate != self.term.alternate_screen() {
            return None;
        }
        let start = self.term.anchor_position(&s.start)?;
        let end = self.term.anchor_position(&s.end)?;
        Some(((start, end), s.rectangle))
    }

    fn selected_text(&self) -> Option<String> {
        let ((start, end), rectangle) = self.selection_span()?;
        let options = vt::RangeOptions {
            rectangle,
            unwrap: true,
            trim: true,
        };
        self.term.text_range(start, end, options)
    }

    /// カーソルのビューポート上の位置（桁, 行）。スクロールして画面の外にあるときは負や画面の高さ以上になる
    fn caret(&self) -> (u16, i64) {
        let (x, y) = self.term.cursor_position();
        let h = self.term.history();
        let active_top = h.total.saturating_sub(u64::from(self.term.size().1));
        (x, active_top as i64 + i64::from(y) - h.offset as i64)
    }

    /// ビューポートの行ごとの、選ばれている桁の範囲
    fn selected_columns(&self) -> Vec<Option<(u16, u16)>> {
        let (cols, rows) = self.term.size();
        let Some((span, rectangle)) = self.selection_span() else {
            return Vec::new();
        };
        let offset = self.term.history().offset;
        (0..u64::from(rows))
            .map(|y| selection::columns_on_row(span, rectangle, offset + y, cols))
            .collect()
    }

    fn feed(&mut self, data: &[u8]) {
        self.term.write(data);
        for e in take_events(&self.queue) {
            if let vt::Event::WritePty(bytes) = e
                && let Some(p) = &self.pty
            {
                p.write(&bytes);
            }
        }
    }

    fn send(&self, data: &str) {
        self.send_bytes(data.as_bytes());
    }

    /// ビューポートに掛かるKitty graphicsの配置を読み、新しい画像はdata URIにして持っておく
    fn update_images(&mut self) -> Vec<vt::KittyPlacement> {
        let cache = &self.images;
        let (placements, new) = self.term.kitty_graphics(&|k| cache.contains_key(&k));
        for img in new {
            if let Some(uri) = image_uri(&img) {
                self.images.insert(img.key, uri);
            }
        }
        self.images
            .retain(|k, _| placements.iter().any(|p| p.image == *k));
        placements
    }

    /// ビューポート上の位置（セル単位の小数）にあるOSC 8のリンク先
    fn link_at(&mut self, (col, row): (f32, f32)) -> Option<String> {
        let frame = self.term.frame();
        let line = frame.lines.get(row.max(0.0) as usize)?;
        line.cells.get(col.max(0.0) as usize)?.hyperlink.clone()
    }

    /// 桁数・行数が変わっていれば端末とPTYへ伝え、変わったかを返す
    fn fit(&mut self, (cols, rows, cell): (u16, u16, vt::CellSize)) -> bool {
        if self.term.size() == (cols, rows) {
            return false;
        }
        let _ = self.term.resize(cols, rows, cell);
        if let Some(p) = &self.pty {
            let _ = p.resize(PtySize { cols, rows });
        }
        true
    }

    /// 利用者の入力（キー・確定した文字・貼り付け）を送る。遡って見ている間なら最新の行へ戻し、
    /// 戻したかを返す（呼び出し側が再描画する）
    fn type_in(&mut self, data: &[u8]) -> bool {
        self.send_bytes(data);
        if data.is_empty() || self.term.viewport_pinned() {
            return false;
        }
        self.term.scroll(Scroll::Bottom);
        true
    }

    fn send_bytes(&self, data: &[u8]) {
        if let Some(p) = &self.pty
            && !data.is_empty()
        {
            p.write(data);
        }
    }
}

/// ターミナル1枚。
#[component]
pub fn TerminalPane(props: TerminalPaneProps) -> impl IntoElement {
    let command = props.command.get_untracked();
    let session: Rc<RefCell<Option<Session>>> = Rc::default();
    let rev = signal(0u64);
    let focused = signal(false);
    // IMEで変換中の文字。確定するまで端末へは送らず、カーソルの位置に重ねて描く
    let composing = signal(String::new());
    // 部品の大きさ（ポイント）。スクロールバーの位置に使う
    let view_size: Rc<Cell<(f32, f32)>> = Rc::default();
    // スクロールバーのつまみを掴んだ位置（つまみの上端からの距離）
    let bar_grab: Rc<Cell<Option<f32>>> = Rc::default();
    let error = signal(String::new());
    let sink = element_ref();
    let dims = signal(Dims::measure(
        props.font_size.get_untracked(),
        props.line_height.get_untracked(),
    ));
    // フォントの大きさ・行の高さが変わったら測り直し、桁数・行数を合わせ直す
    {
        let session = session.clone();
        let view_size = view_size.clone();
        let (font_size, line_height) = (props.font_size, props.line_height);
        effect(move || {
            let d = Dims::measure(font_size.get(), line_height.get());
            if d == dims.get_untracked() {
                return;
            }
            dims.set(d);
            if let Some(s) = session.borrow_mut().as_mut() {
                s.fit(d.grid(view_size.get()));
            }
            rev.update(|r| *r += 1);
        });
    }

    // キー（文字のないもの）はフォーカス中だけ割り当てる
    {
        let session = session.clone();
        effect(move || {
            if !focused.get() {
                return;
            }
            // 選択範囲のコピー。設定のキーバインドへ移すまでの仮の割り当て
            let copy_key = if apple_keys() {
                "cmd+c"
            } else {
                "ctrl+shift+c"
            };
            {
                let session = session.clone();
                on_key_with(
                    copy_key,
                    KeyOptions {
                        when: When::Always,
                        for_focus: true,
                        ..Default::default()
                    },
                    move |_| {
                        if let Some(text) =
                            session.borrow().as_ref().and_then(Session::selected_text)
                        {
                            drop(set_clipboard_text(text));
                        }
                    },
                );
            }
            // macOSのCmd+Vは隠したテキスト欄の貼り付け（on_paste）として届く
            if !apple_keys() {
                let session = session.clone();
                on_key_with(
                    "ctrl+shift+v",
                    KeyOptions {
                        when: When::Always,
                        for_focus: true,
                        ..Default::default()
                    },
                    move |_| {
                        let session = session.clone();
                        spawn(async move {
                            let text = clipboard_text().await;
                            let scrolled = session.borrow_mut().as_mut().is_some_and(|s| {
                                let bytes = s.term.encode_paste(&text);
                                s.type_in(&bytes)
                            });
                            if scrolled {
                                rev.update(|r| *r += 1);
                            }
                        });
                    },
                );
            }
            for (key, bytes) in keys::bindings(apple_keys()) {
                let session = session.clone();
                on_key_with(
                    &key,
                    KeyOptions {
                        when: When::Always,
                        repeat: true,
                        for_focus: true,
                        ..Default::default()
                    },
                    move |_| {
                        let scrolled = session.borrow_mut().as_mut().is_some_and(|s| {
                            let data = bytes.encode(s.term.dec_mode(1));
                            s.type_in(data.as_bytes())
                        });
                        if scrolled {
                            rev.update(|r| *r += 1);
                        }
                    },
                );
            }
        });
    }

    let on_layout = {
        let session = session.clone();
        let view_size = view_size.clone();
        move |bounds: &Bounds<Points>| {
            let size = (bounds.size.width.0, bounds.size.height.0);
            view_size.set(size);
            let (cols, rows, cell) = dims.get_untracked().grid(size);
            let mut guard = session.borrow_mut();
            if let Some(s) = guard.as_mut() {
                if s.fit((cols, rows, cell)) {
                    drop(guard);
                    rev.update(|r| *r += 1);
                }
                return;
            }
            // 実測のサイズが分かってから起動する
            let (mut term, queue) = match new_terminal(cols, rows) {
                Ok(t) => t,
                Err(e) => return error.set(e),
            };
            let _ = term.resize(cols, rows, cell);
            *guard = Some(Session::new(term, queue));
            drop(guard);
            let output = session.clone();
            match spawn_pty(command.clone(), PtySize { cols, rows }, move |chunk| {
                if let Some(s) = output.borrow_mut().as_mut() {
                    s.feed(chunk);
                }
                rev.update(|r| *r += 1);
            }) {
                Ok(p) => {
                    if let Some(s) = session.borrow_mut().as_mut() {
                        s.pty = Some(p);
                    }
                }
                Err(e) => error.set(e),
            }
            rev.update(|r| *r += 1);
        }
    };

    let painter = {
        let session = session.clone();
        let view_size = view_size.clone();
        move || {
            rev.get();
            let focused = focused.get();
            match session.borrow_mut().as_mut() {
                Some(s) => {
                    let selected = s.selected_columns();
                    let composition = composing.get();
                    let (w, h) = view_size.get();
                    let d = dims.get();
                    let metrics = paint::Metrics {
                        cw: d.cw,
                        lh: d.lh,
                        glyph_height: d.glyph_height,
                        font_size: d.font_size,
                        width: w,
                        height: h,
                    };
                    let placements = s.update_images();
                    let images: Vec<paint::ImageDraw> = placements
                        .iter()
                        .filter_map(|placement| {
                            Some(paint::ImageDraw {
                                uri: s.images.get(&placement.image)?,
                                placement,
                            })
                        })
                        .collect();
                    let p = paint::draw(
                        s.term.frame(),
                        &selected,
                        &composition,
                        &images,
                        focused,
                        &metrics,
                    );
                    match scrollbar::thumb(s.term.history(), h) {
                        Some((top, height)) => {
                            let fg = s.term.frame().foreground;
                            paint::scrollbar(
                                p,
                                fg,
                                w - scrollbar::WIDTH,
                                top,
                                scrollbar::WIDTH,
                                height,
                            )
                        }
                        None => p,
                    }
                }
                None => Painter::new(),
            }
        }
    };

    // アプリがマウスを掴んでいる間（トラッキング中）のクリック・ドラッグ・ホイールはアプリへ送る。
    // Shiftを押している間は掴まれていても送らず、選択・スクロールに使う
    let cell_at = move |p: Point<Points>| {
        let d = dims.get_untracked();
        (p.x.0 / d.cw, p.y.0 / d.lh)
    };
    let dragging: Rc<Cell<Option<vt::MouseButton>>> = Rc::default();
    let report = move |s: &mut Session,
                       action: vt::MouseAction,
                       button: Option<vt::MouseButton>,
                       mods: vt::Mods,
                       at: Point<Points>,
                       pressed: bool| {
        let (col, row) = cell_at(at);
        let bytes = s.term.encode_mouse(&vt::MouseInput {
            action,
            button,
            mods,
            col,
            row,
            any_button_pressed: pressed,
        });
        s.send_bytes(&bytes);
    };

    let on_press_down = {
        let session = session.clone();
        let dragging = dragging.clone();
        let view_size = view_size.clone();
        let bar_grab = bar_grab.clone();
        move |e: &PressEvent| {
            sink.focus();
            let mut guard = session.borrow_mut();
            let Some(s) = guard.as_mut() else {
                return;
            };
            // OSC 8のリンクは、Ctrl（macOSはCmd）を押しながらのクリックで開く
            let link_modifier = if apple_keys() {
                e.modifiers.cmd
            } else {
                e.modifiers.ctrl
            };
            if link_modifier
                && let Some(uri) = s.link_at(cell_at(e.position))
                && is_openable_link(&uri)
            {
                drop(guard);
                drop(open_url(uri));
                return;
            }
            // スクロールバー。つまみの外を押したら、つまみの中央をそこへ動かしてから掴む
            let (w, h) = view_size.get();
            if e.position.x.0 >= w - scrollbar::WIDTH
                && let Some((top, height)) = scrollbar::thumb(s.term.history(), h)
            {
                let y = e.position.y.0;
                let grab = if (top..top + height).contains(&y) {
                    y - top
                } else {
                    height / 2.0
                };
                bar_grab.set(Some(grab));
                let row = scrollbar::row_at(s.term.history(), h, y - grab);
                s.term.scroll(Scroll::Row(row));
                drop(guard);
                rev.update(|r| *r += 1);
                return;
            }
            if !e.modifiers.shift && s.term.mouse_tracking() {
                let left = vt::MouseButton::Left;
                dragging.set(Some(left));
                let mods = mouse::mods(&e.modifiers);
                report(
                    s,
                    vt::MouseAction::Press,
                    Some(left),
                    mods,
                    e.position,
                    true,
                );
                return;
            }
            // Altを押しながらのドラッグは矩形で選ぶ
            s.start_selection(cell_at(e.position), e.clicks, e.modifiers.alt);
            drop(guard);
            rev.update(|r| *r += 1);
        }
    };

    let on_mouse_move = {
        let session = session.clone();
        let dragging = dragging.clone();
        let bar_grab = bar_grab.clone();
        move |e: &MouseEvent| {
            let mut guard = session.borrow_mut();
            let Some(s) = guard.as_mut() else {
                return;
            };
            if let Some(grab) = bar_grab.get() {
                if e.pressed_button == Some(MouseButton::Left) {
                    let (_, h) = view_size.get();
                    let row = scrollbar::row_at(s.term.history(), h, e.position.y.0 - grab);
                    s.term.scroll(Scroll::Row(row));
                    drop(guard);
                    rev.update(|r| *r += 1);
                    return;
                }
                bar_grab.set(None);
            }
            let mods = mouse::mods(&e.modifiers);
            let motion = vt::MouseAction::Motion;
            let left_held = e.pressed_button == Some(MouseButton::Left);
            // 要素の外で離したボタンは`on_mouse_up`に届かないため、ボタンの無い移動で終わりとみなす
            if !left_held {
                s.drag = None;
                if let Some(b) = dragging.take() {
                    report(
                        s,
                        vt::MouseAction::Release,
                        Some(b),
                        mods,
                        e.position,
                        false,
                    );
                }
            }
            if let Some(b) = dragging.get() {
                report(s, motion, Some(b), mods, e.position, true);
            } else if s.drag.is_some() {
                s.extend_selection(cell_at(e.position));
                drop(guard);
                rev.update(|r| *r += 1);
            } else if !e.modifiers.shift && s.term.dec_mode(1003) {
                // ボタンを押していない間の移動を求めるのはDEC 1003だけ
                report(s, motion, None, mods, e.position, false);
            }
        }
    };

    // nshの押下（on_press_up）はポインタが少し動くと終わってしまうため、ドラッグの終わりはここで見る
    let on_mouse_up = {
        let session = session.clone();
        move |e: &MouseEvent| {
            let mut guard = session.borrow_mut();
            let Some(s) = guard.as_mut() else {
                return;
            };
            let Some(button) = e.button.and_then(mouse::button) else {
                return;
            };
            let mods = mouse::mods(&e.modifiers);
            if button == vt::MouseButton::Left {
                bar_grab.set(None);
                s.drag = None;
                if let Some(b) = dragging.take() {
                    report(
                        s,
                        vt::MouseAction::Release,
                        Some(b),
                        mods,
                        e.position,
                        false,
                    );
                }
                return;
            }
            if e.modifiers.shift || !s.term.mouse_tracking() {
                return;
            }
            // nshは左以外のボタンの押下を知らせないため、離したときに押下と解放をまとめて送る
            let mods = mouse::mods(&e.modifiers);
            report(
                s,
                vt::MouseAction::Press,
                Some(button),
                mods,
                e.position,
                true,
            );
            report(
                s,
                vt::MouseAction::Release,
                Some(button),
                mods,
                e.position,
                false,
            );
        }
    };

    let on_wheel = {
        let session = session.clone();
        let carry = Cell::new(0.0f32);
        move |e: &WheelEvent| {
            let mut c = carry.get();
            let lines = mouse::wheel_lines(&e.delta, dims.get_untracked().lh, &mut c);
            carry.set(c);
            if lines == 0 {
                return;
            }
            let mut guard = session.borrow_mut();
            let Some(s) = guard.as_mut() else {
                return;
            };
            let count = lines.unsigned_abs().min(mouse::MAX_WHEEL_REPORTS as u32);
            if !e.modifiers.shift && s.term.mouse_tracking() {
                let button = if lines < 0 {
                    vt::MouseButton::WheelUp
                } else {
                    vt::MouseButton::WheelDown
                };
                let mods = mouse::mods(&e.modifiers);
                for _ in 0..count {
                    report(
                        s,
                        vt::MouseAction::Press,
                        Some(button),
                        mods,
                        e.position,
                        false,
                    );
                }
                return;
            }
            // 代替スクリーン（less・vimなど）にはスクロールバックが無いため、
            // ホイールを矢印キーとして送る（DEC 1007、既定で有効）
            if s.term.alternate_screen() && s.term.dec_mode(1007) {
                let arrow = keys::KeyBytes::Cursor(if lines < 0 { 'A' } else { 'B' });
                s.send(&arrow.encode(s.term.dec_mode(1)).repeat(count as usize));
                return;
            }
            s.term.scroll(Scroll::Delta(lines as isize));
            drop(guard);
            rev.update(|r| *r += 1);
        }
    };

    // 文字の入力はIMEのため隠したテキスト欄で受ける。確定した分だけ送り、欄は空に戻す
    // 再描画（rev）のたびにカーソルの位置（ポイント）を読み直す
    let caret = {
        let session = session.clone();
        move || {
            rev.get();
            let Ok(guard) = session.try_borrow() else {
                return (0.0, 0.0);
            };
            guard.as_ref().map_or((0.0, 0.0), |s| {
                let (x, y) = s.caret();
                let d = dims.get();
                (f32::from(x) * d.cw, y as f32 * d.lh)
            })
        }
    };
    let caret = Rc::new(caret);
    let caret_y = caret.clone();

    let on_change = {
        let session = session.clone();
        move |text: &str| {
            if text.is_empty() {
                return;
            }
            let scrolled = session
                .borrow_mut()
                .as_mut()
                .is_some_and(|s| s.type_in(text.as_bytes()));
            if scrolled {
                rev.update(|r| *r += 1);
            }
            sink.set_selection(0, text.encode_utf16().count() as u32);
            sink.insert_text("");
        }
    };

    // 貼り付けは欄へ入れず、ブラケットペーストの有無に合わせて直接PTYへ送る
    let on_paste = {
        let session = session.clone();
        move |e: &PasteEvent| {
            if e.text.is_empty() {
                return;
            }
            let scrolled = session.borrow_mut().as_mut().is_some_and(|s| {
                let bytes = s.term.encode_paste(&e.text);
                s.type_in(&bytes)
            });
            if scrolled {
                rev.update(|r| *r += 1);
            }
        }
    };

    view()
        .flex_1()
        .child(text(move || error.get()).text_xs())
        .child(
            view()
                .flex_1()
                .overflow_hidden()
                .on_layout(on_layout)
                .cursor({
                    let session = session.clone();
                    move || {
                        rev.get();
                        let shape = session
                            .try_borrow()
                            .ok()
                            .and_then(|s| s.as_ref().map(|s| s.term.mouse_shape()))
                            .unwrap_or(8);
                        mouse::cursor(shape)
                    }
                })
                .on_wheel(on_wheel)
                .on_press_down(on_press_down)
                .on_mouse_move(on_mouse_move)
                .on_mouse_up(on_mouse_up)
                .child(canvas(painter).absolute().inset_0())
                .child(
                    input()
                        .element_ref(&sink)
                        .absolute()
                        .left(px(0.0))
                        .top(px(0.0))
                        // IMEの候補ウィンドウが変換中の文字の下に出るよう、カーソルの位置へ動かす
                        .translate_x(move || DefiniteLength::from(px(caret().0)))
                        .translate_y(move || DefiniteLength::from(px(caret_y().1)))
                        .w(px(1.0))
                        .h(px(dims.get_untracked().lh))
                        .opacity(0.02)
                        .caret(false)
                        .auto_correct(false)
                        .value(String::new())
                        .on_change(on_change)
                        .on_composition_change(move |c: &Composition| composing.set(c.text.clone()))
                        .paste_behavior(PasteBehavior::Report)
                        .on_paste(on_paste)
                        .on_focus(move || focused.set(true))
                        .on_blur(move || focused.set(false)),
                ),
        )
}

/// 画像をキャンバスで描けるPNGのdata URIにする
fn image_uri(img: &vt::KittyImage) -> Option<String> {
    use base64::Engine;
    let mut bytes = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut bytes, img.width, img.height);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut w = enc.write_header().ok()?;
        w.write_image_data(&img.rgba).ok()?;
    }
    let data = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:image/png;base64,{data}"))
}

/// OSC 8のリンクのうち開いてよいもの。アプリが出力したリンクから任意のスキーム
/// （file:や独自スキームのハンドラ）を起動させない
fn is_openable_link(uri: &str) -> bool {
    uri.split_once(':').is_some_and(|(scheme, _)| {
        ["http", "https", "mailto"].contains(&scheme.to_ascii_lowercase().as_str())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_web_and_mail_links_open() {
        assert!(is_openable_link("https://example.com"));
        assert!(is_openable_link("HTTP://example.com"));
        assert!(is_openable_link("mailto:a@example.com"));
        assert!(!is_openable_link("file:///etc/passwd"));
        assert!(!is_openable_link("ms-settings:"));
        assert!(!is_openable_link("example.com"));
    }
}
