//! ターミナル1枚の部品。PTYの出力をlibghostty-vtのエミュレータ（`vt`）へ流し、ビューポートの`Frame`を
//! Canvasへ自前で描く（`paint`）。nsh-baseの`Terminal`は行をテキストとして並べるため、ZWJ連結の
//! 絵文字・行の高さいっぱいの罫線とブロック要素・テーマの色・カーソルの形を満たせない。
//!
//! 文字の入力はIMEのため、カーソルの位置に置いた見えないテキスト欄で受ける。

mod keys;
mod paint;

use std::{
    cell::RefCell,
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
        if let Some(p) = &self.pty
            && !data.is_empty()
        {
            p.write(data.as_bytes());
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
            let mut guard = session.borrow_mut();
            if let Some(s) = guard.as_mut() {
                if s.term.size() != (cols, rows) {
                    let _ = s.term.resize(cols, rows, vt::CellSize::default());
                    if let Some(p) = &s.pty {
                        let _ = p.resize(PtySize { cols, rows });
                    }
                    rev.update(|r| *r += 1);
                }
                return;
            }
            // 実測のサイズが分かってから起動する
            let (term, queue) = match new_terminal(cols, rows) {
                Ok(t) => t,
                Err(e) => return error.set(e),
            };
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

    let on_wheel = {
        let session = session.clone();
        move |e: &WheelEvent| {
            let lines = match e.delta {
                WheelDelta::Lines(d) => (d.y * 3.0).round() as isize,
                WheelDelta::Points(d) => (d.y.0 / lh).round() as isize,
            };
            if lines == 0 {
                return;
            }
            if let Some(s) = session.borrow_mut().as_mut() {
                s.term.scroll(Scroll::Delta(lines));
            }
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

    view()
        .flex_1()
        .child(text(move || error.get()).text_xs())
        .child(
            view()
                .flex_1()
                .overflow_hidden()
                .on_layout(on_layout)
                .on_wheel(on_wheel)
                .on_press(move |_: &PressEvent| sink.focus())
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
                        .on_focus(move || focused.set(true))
                        .on_blur(move || focused.set(false)),
                ),
        )
}
