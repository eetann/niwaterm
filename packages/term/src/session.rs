//! 端末セッション（PTY＋エミュレータ）。PTYの出力をエミュレータへ流し込み、
//! エミュレータが返す出来事のうちPTYへの返事はその場で送り、残りを呼び出し側へ渡す。
//!
//! PTYの出力は読み取りスレッドから[`Session::spawn`]へ渡したコールバックへ届く。
//! 呼び出し側がそれを自分のスレッドへ運び、[`Session::feed`]で流し込む

use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};

use crate::{
    pty::{self, Pty, PtyCommand, PtyEvent, PtySize},
    vt::{self, Scroll},
};

/// スクロールバックの行数の既定値
const SCROLLBACK: u64 = 10_000;

/// libghostty-vtのコールバックから受け取った出来事を、`write`の後でまとめて処理するための入れ物
type EventQueue = Arc<Mutex<Vec<vt::Event>>>;

fn take_events(queue: &EventQueue) -> Vec<vt::Event> {
    std::mem::take(&mut *queue.lock().unwrap_or_else(|e| e.into_inner()))
}

/// [`Session::spawn`]の起動オプション
#[derive(Debug, Default)]
pub struct SpawnOptions {
    pub shell: Option<String>,
    /// 起動コマンドそのもの。あればshellより優先する
    pub argv: Option<Vec<String>>,
    pub cols: u16,
    pub rows: u16,
    pub cwd: Option<String>,
    /// シェルへ足す環境変数。同じ名前なら後ろのものが勝つ
    pub env: Vec<(String, String)>,
    pub max_scrollback: Option<u64>,
}

pub struct Session {
    pub term: vt::Terminal,
    queue: EventQueue,
    pty: Pty,
}

impl Session {
    /// シェルを起動する。`on_pty`は読み取り・終了待ちのスレッドから呼ばれる
    pub fn spawn(
        opts: SpawnOptions,
        on_pty: impl FnMut(PtyEvent) + Send + 'static,
    ) -> Result<Self, String> {
        let queue: EventQueue = Arc::default();
        let sink = queue.clone();
        let scrollback = opts.max_scrollback.unwrap_or(SCROLLBACK);
        let mut term = vt::Terminal::new(opts.cols, opts.rows, scrollback, move |e| {
            sink.lock().unwrap_or_else(|e| e.into_inner()).push(e);
        })?;
        let _ = term.resize(
            opts.cols,
            opts.rows,
            vt::CellSize {
                width: 8,
                height: 18,
            },
        );

        let argv = opts
            .argv
            .unwrap_or_else(|| pty::shell_command(opts.shell.as_deref(), cfg!(windows)));
        let env = pty::build_env(
            std::env::vars_os(),
            &argv,
            "xterm-256color",
            &opts.env,
            &pty::process_env_context(),
        );
        let pty = Pty::spawn(
            PtyCommand {
                argv,
                cwd: opts.cwd.map(PathBuf::from),
                env,
                size: PtySize {
                    cols: opts.cols,
                    rows: opts.rows,
                },
            },
            on_pty,
        )
        .map_err(|e| e.to_string())?;
        Ok(Self { term, queue, pty })
    }

    /// エミュレータへ流し込み、PTYへの返事を送って、残りの出来事を返す
    pub fn feed(&mut self, data: &[u8]) -> Vec<vt::Event> {
        self.term.write(data);
        let mut out = Vec::new();
        for e in take_events(&self.queue) {
            match e {
                vt::Event::WritePty(bytes) => self.send_bytes(&bytes),
                other => out.push(other),
            }
        }
        out
    }

    pub fn send(&self, data: &str) {
        self.send_bytes(data.as_bytes());
    }

    pub fn send_bytes(&self, data: &[u8]) {
        if !data.is_empty() {
            self.pty.write(data);
        }
    }

    /// 利用者の入力（キー・確定した文字・貼り付け）を送る。遡って見ている間なら最新の行へ戻し、
    /// 戻したかを返す（呼び出し側が再描画する）
    pub fn type_in(&mut self, data: &[u8]) -> bool {
        self.send_bytes(data);
        if data.is_empty() || self.term.viewport_pinned() {
            return false;
        }
        self.term.scroll(Scroll::Bottom);
        true
    }

    /// 桁数・行数が変わっていれば端末とPTYへ伝え、変わったかを返す
    pub fn fit(&mut self, cols: u16, rows: u16, cell: vt::CellSize) -> bool {
        let changed = self.term.size() != (cols, rows);
        // セルの寸法（ピクセル単位の報告に使う）だけが変わることもあるので、端末へは必ず伝える
        let _ = self.term.resize(cols, rows, cell);
        if changed {
            let _ = self.pty.resize(PtySize { cols, rows });
        }
        self.flush_replies();
        changed
    }

    /// シェルを止める
    pub fn kill(&self) {
        self.pty.kill();
    }

    /// エミュレータが積んだPTYへの返事を送る。他の出来事は次の`feed`まで残す。
    ///
    /// DEC 2048（リサイズの報告）を有効にしたnvim等はSIGWINCHを見ないので、出力が来て`feed`が
    /// 流すまで待つと、その間ずっと前の大きさのまま描き続ける
    fn flush_replies(&self) {
        let events = take_events(&self.queue);
        let mut rest = Vec::new();
        for e in events {
            match e {
                vt::Event::WritePty(bytes) => self.send_bytes(&bytes),
                other => rest.push(other),
            }
        }
        self.queue
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .splice(0..0, rest);
    }
}
