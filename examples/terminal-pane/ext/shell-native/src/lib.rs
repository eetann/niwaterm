//! 手元のシェルを1つ起動して`TerminalPane`に描かせる拡張。部品のクレートを使う最小の形

use niwaterm_terminal_pane::{
    PaneSession, TerminalPane,
    term::{Session, SpawnOptions, pty::PtyEvent, vt},
};
use nsh_core::prelude::*;
use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};

#[native_module("shell-native")]
fn native(registry: &mut Registry) {
    registry.register::<TerminalPane>().class::<LocalShell>();
}

/// 手元のPTYで動くシェル1つ。
#[class]
pub struct LocalShell {
    id: u64,
    /// 待っている`pump`が持ち出している間はNone
    output: Option<UnboundedReceiver<PtyEvent>>,
}

#[class]
impl LocalShell {
    /// 既定のシェルを起動する。
    pub fn new() -> Result<Self, String> {
        let (tx, output) = unbounded_channel();
        // 大きさは部品の`onResize`で合わせる
        let options = SpawnOptions {
            cols: 80,
            rows: 24,
            ..Default::default()
        };
        let core = Session::spawn(options, move |event| {
            let _ = tx.send(event);
        })?;
        Ok(Self {
            id: niwaterm_terminal_pane::register(PaneSession::new(core)),
            output: Some(output),
        })
    }

    /// `TerminalPane`の`session`へ渡す番号。
    pub fn id(&self) -> f64 {
        self.id as f64
    }

    /// 出力を待って端末へ流し込む。シェルが終わったらfalse。
    pub async fn pump(this: Instance<Self>) -> bool {
        let Some(mut output) = this.with_mut(|s| s.output.take()) else {
            return false;
        };
        let Some(PtyEvent::Output(data)) = output.recv().await else {
            return false;
        };
        if this.is_disposed() {
            return false;
        }
        this.with_mut(|s| {
            s.output = Some(output);
            let Some(shared) = niwaterm_terminal_pane::get(s.id) else {
                return false;
            };
            let mut guard = shared.borrow_mut();
            let Some(session) = guard.as_mut() else {
                return false;
            };
            session.core.feed(&data);
            session.touch();
            true
        })
    }

    /// 桁数・行数とセルの寸法（ピクセル）を合わせる。
    pub fn resize(&mut self, cols: f64, rows: f64, cell_width: f64, cell_height: f64) {
        let Some(shared) = niwaterm_terminal_pane::get(self.id) else {
            return;
        };
        if let Some(session) = shared.borrow_mut().as_mut() {
            let cell = vt::CellSize {
                width: cell_width.max(1.0) as u32,
                height: cell_height.max(1.0) as u32,
            };
            if session.core.fit(cols as u16, rows as u16, cell) {
                session.touch();
            }
        }
    }

    /// 画面に見えている文字。
    pub fn screen_text(&mut self) -> String {
        niwaterm_terminal_pane::get(self.id)
            .and_then(|shared| shared.borrow_mut().as_mut().map(|s| s.core.term.text()))
            .unwrap_or_default()
    }
}

impl Drop for LocalShell {
    fn drop(&mut self) {
        if let Some(session) = niwaterm_terminal_pane::unregister(self.id) {
            session.core.kill();
        }
    }
}
