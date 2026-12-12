//! ターミナルの描画方式を比べるための部品。PTYとlibghostty-vtのエミュレータ（`vt`）は共通で、
//! 描画だけを切り替える。
//!
//! - `nsh`: nsh-baseの`Terminal`（行ごとのテキストを仮想化リストで並べる）に、エミュレータを
//!   `TerminalEmulator`として差し込む
//! - `canvas`: ビューポートの`Frame`をCanvasへセル単位で描く

mod canvas_view;
mod nsh_view;

use std::sync::{Arc, Mutex};

use nsh_core::prelude::*;

use crate::pty::{self, Pty, PtyCommand, PtyEvent, PtySize};
use crate::vt;

/// The props of [`TerminalPane`].
#[derive(Debug, Clone, PartialEq, Props)]
pub struct TerminalPaneProps {
    /// 描画方式: `"nsh"`（nsh-baseのTerminal）か`"canvas"`（Canvasへ自前で描く）
    pub renderer: Prop<SharedString>,
    /// 起動するコマンドライン（空白区切り）。省略時はOSの既定のシェル
    pub command: Prop<Option<SharedString>>,
}

/// 端末のフォント。描画方式の比較なので両方で同じものを使う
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

/// ターミナル1枚。描画方式は`renderer`で選ぶ。
#[component]
pub fn TerminalPane(props: TerminalPaneProps) -> impl IntoElement {
    let renderer = props.renderer.get_untracked();
    // 描画方式の比較用。`NIWATERM_RENDER_DEMO`にコマンドラインを入れると、両方の方式で同じものを流す。
    // `{renderer}`は描画方式の名前に置き換える
    let command = props.command.get_untracked().or_else(|| {
        std::env::var("NIWATERM_RENDER_DEMO")
            .ok()
            .map(|c| c.replace("{renderer}", &renderer).into())
    });
    match renderer.as_ref() {
        "nsh" => nsh_view::pane(command).into_element(),
        _ => canvas_view::pane(command).into_element(),
    }
}
