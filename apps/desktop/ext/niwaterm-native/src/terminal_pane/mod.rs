//! ターミナル1枚の部品。PTYの出力をlibghostty-vtのエミュレータ（`vt`）へ流し、ビューポートの`Frame`を
//! Canvasへ自前で描く（`paint`）。nsh-baseの`Terminal`は行をテキストとして並べるため、ZWJ連結の
//! 絵文字・行の高さいっぱいの罫線とブロック要素・テーマの色・カーソルの形を満たせない。
//!
//! 文字の入力はIMEのため、カーソルの位置に置いた見えないテキスト欄で受ける。

mod keys;
mod mouse;
mod paint;

use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    sync::{Arc, Mutex},
};

use nsh_core::{element::input, keymap::When, prelude::*};

use crate::pty::{self, Pty, PtyCommand, PtyEvent, PtySize};
use crate::vt::{self, Scroll};

/// The props of [`TerminalPane`].
#[derive(Debug, Clone, PartialEq, Props)]
pub struct TerminalPaneProps {
    /// 起動するコマンドライン（空白区切り）。省略時はOSの既定のシェル
    pub command: Prop<Option<SharedString>>,
}

#[cfg(windows)]
const FONT_FAMILY: &str = "Cascadia Mono";
#[cfg(not(windows))]
const FONT_FAMILY: &str = "Menlo";
const FONT_SIZE: f32 = 14.0;
const LINE_HEIGHT: f32 = 19.0;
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
        &[],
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
}

impl Session {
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
    let error = signal(String::new());
    let sink = element_ref();
    let font = paint::font_css(false, false);
    let cw = measure_text(&font, "0000000000").0 / 10.0;
    let metrics = text_metrics(&font, "│");
    let glyph_height = (metrics.ascent + metrics.descent).0;
    let lh = LINE_HEIGHT;

    // キー（文字のないもの）はフォーカス中だけ割り当てる
    {
        let session = session.clone();
        effect(move || {
            if !focused.get() {
                return;
            }
            let ctrl: Vec<String> = ('a'..='z').map(|c| format!("ctrl+{c}")).collect();
            for key in keys::BOUND_KEYS.iter().map(|k| (*k).to_owned()).chain(ctrl) {
                let session = session.clone();
                let k = key.clone();
                on_key_with(
                    &key,
                    KeyOptions {
                        when: When::Always,
                        repeat: true,
                        for_focus: true,
                        ..Default::default()
                    },
                    move |_| {
                        if let Some(s) = session.borrow().as_ref()
                            && let Some(bytes) = keys::key_bytes(&k, s.term.dec_mode(1))
                        {
                            s.send(&bytes);
                        }
                    },
                );
            }
        });
    }

    let on_layout = {
        let session = session.clone();
        move |bounds: &Bounds<Points>| {
            let cols = ((bounds.size.width.0 / cw).floor() as u16).max(1);
            let rows = ((bounds.size.height.0 / lh).floor() as u16).max(1);
            // ピクセル単位の報告（SGR-Pixels・XTWINOPS）はポイントで答える
            let cell = vt::CellSize {
                width: cw.round() as u32,
                height: lh.round() as u32,
            };
            let mut guard = session.borrow_mut();
            if let Some(s) = guard.as_mut() {
                if s.term.size() != (cols, rows) {
                    let _ = s.term.resize(cols, rows, cell);
                    if let Some(p) = &s.pty {
                        let _ = p.resize(PtySize { cols, rows });
                    }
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
            *guard = Some(Session {
                term,
                queue,
                pty: None,
            });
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
        move || {
            rev.get();
            let focused = focused.get();
            match session.borrow_mut().as_mut() {
                Some(s) => paint::draw(s.term.frame(), cw, lh, focused, glyph_height),
                None => Painter::new(),
            }
        }
    };

    // アプリがマウスを掴んでいる間（トラッキング中）のクリック・ドラッグ・ホイールはアプリへ送る。
    // Shiftを押している間は掴まれていても送らない（選択・スクロールに使う）
    let cell_at = move |p: Point<Points>| (p.x.0 / cw, p.y.0 / lh);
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
        move |e: &PressEvent| {
            sink.focus();
            if let Some(s) = session.borrow_mut().as_mut()
                && !e.modifiers.shift
                && s.term.mouse_tracking()
            {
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
            }
        }
    };

    let on_mouse_move = {
        let session = session.clone();
        let dragging = dragging.clone();
        move |e: &MouseEvent| {
            let mut guard = session.borrow_mut();
            let Some(s) = guard.as_mut() else {
                return;
            };
            let mods = mouse::mods(&e.modifiers);
            let motion = vt::MouseAction::Motion;
            match dragging.get() {
                Some(b) => report(s, motion, Some(b), mods, e.position, true),
                // ボタンを押していない間の移動を求めるのはDEC 1003だけ
                None if !e.modifiers.shift && s.term.dec_mode(1003) => {
                    report(s, motion, None, mods, e.position, false)
                }
                None => {}
            }
        }
    };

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
            let release = vt::MouseAction::Release;
            if dragging.get() == Some(button) {
                dragging.set(None);
                report(s, release, Some(button), mods, e.position, false);
            } else if !e.modifiers.shift && s.term.mouse_tracking() {
                // nshは左以外のボタンの押下を知らせないため、離したときに押下と解放をまとめて送る
                report(
                    s,
                    vt::MouseAction::Press,
                    Some(button),
                    mods,
                    e.position,
                    true,
                );
                report(s, release, Some(button), mods, e.position, false);
            }
        }
    };

    let on_wheel = {
        let session = session.clone();
        let carry = Cell::new(0.0f32);
        move |e: &WheelEvent| {
            let mut c = carry.get();
            let lines = mouse::wheel_lines(&e.delta, lh, &mut c);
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
                let key = if lines < 0 { "up" } else { "down" };
                if let Some(bytes) = keys::key_bytes(key, s.term.dec_mode(1)) {
                    s.send(&bytes.repeat(count as usize));
                }
                return;
            }
            s.term.scroll(Scroll::Delta(lines as isize));
            rev.update(|r| *r += 1);
        }
    };

    // 文字の入力はIMEのため隠したテキスト欄で受ける。確定した分だけ送り、欄は空に戻す
    let on_change = {
        let session = session.clone();
        move |text: &str| {
            if text.is_empty() {
                return;
            }
            if let Some(s) = session.borrow().as_ref() {
                s.send(text);
            }
            sink.set_selection(0, text.encode_utf16().count() as u32);
            sink.insert_text("");
        }
    };

    // 貼り付けは欄へ入れず、ブラケットペーストの有無に合わせて直接PTYへ送る
    let on_paste = {
        let session = session.clone();
        move |e: &PasteEvent| {
            if let Some(s) = session.borrow().as_ref()
                && !e.text.is_empty()
            {
                s.send_bytes(&s.term.encode_paste(&e.text));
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
                        .w(px(1.0))
                        .h(px(lh))
                        .opacity(0.02)
                        .caret(false)
                        .auto_correct(false)
                        .value(String::new())
                        .on_change(on_change)
                        .paste_behavior(PasteBehavior::Report)
                        .on_paste(on_paste)
                        .on_focus(move || focused.set(true))
                        .on_blur(move || focused.set(false)),
                ),
        )
}
