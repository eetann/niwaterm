//! 端末セッション（エミュレータ＋入力の送り先）。手元のPTYを動かすものと、サーバーの端末の
//! 複製（ADR 0012）の2通りがある。
//!
//! PTYのセッションは、PTYの出力をエミュレータへ流し込み、エミュレータが返す出来事のうちPTYへの
//! 返事はその場で送り、残りを呼び出し側へ渡す。PTYの出力は読み取りスレッドから[`Session::spawn`]へ
//! 渡したコールバックへ届く。呼び出し側がそれを自分のスレッドへ運び、[`Session::feed`]で流し込む。
//!
//! 複製のセッションは、サーバーから届いたスナップショットで端末を作り直し（[`Session::restore`]）、
//! 続きの出力を[`Session::feed`]で流し込む。端末への問い合わせへの返事はサーバーの正本が返すので、
//! 複製が積んだ返事は捨てる。入力は作るときに渡した送り口からサーバーへ送る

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

/// 複製の入力をサーバーへ送る口
type RemoteSend = Box<dyn Fn(&[u8]) + Send>;

/// 入力の送り先
enum Backend {
    Pty(Pty),
    /// サーバーの端末の複製。入力はサーバーへ送る
    Remote(RemoteSend),
}

pub struct Session {
    pub term: vt::Terminal,
    queue: EventQueue,
    backend: Backend,
}

/// 出来事を`queue`へ積む端末を作る
fn terminal_sink(queue: &EventQueue) -> impl FnMut(vt::Event) + Send + 'static {
    let sink = queue.clone();
    move |e| sink.lock().unwrap_or_else(|e| e.into_inner()).push(e)
}

impl Session {
    /// シェルを起動する。`on_pty`は読み取り・終了待ちのスレッドから呼ばれる
    pub fn spawn(
        opts: SpawnOptions,
        on_pty: impl FnMut(PtyEvent) + Send + 'static,
    ) -> Result<Self, String> {
        let queue: EventQueue = Arc::default();
        let scrollback = opts.max_scrollback.unwrap_or(SCROLLBACK);
        let mut term = vt::Terminal::new(opts.cols, opts.rows, scrollback, terminal_sink(&queue))?;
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
        Ok(Self {
            term,
            queue,
            backend: Backend::Pty(pty),
        })
    }

    /// サーバーの端末の複製を作る。最初のスナップショットが届くまでは`cols`×`rows`の空の画面で、
    /// 入力は`send`でサーバーへ送る
    pub fn replica(
        cols: u16,
        rows: u16,
        scrollback: Option<u64>,
        send: impl Fn(&[u8]) + Send + 'static,
    ) -> Result<Self, String> {
        let queue: EventQueue = Arc::default();
        let term = vt::Terminal::new(
            cols,
            rows,
            scrollback.unwrap_or(SCROLLBACK),
            terminal_sink(&queue),
        )?;
        Ok(Self {
            term,
            queue,
            backend: Backend::Remote(Box::new(send)),
        })
    }

    /// シェルのプロセスID。Unixではシェルが率いるセッション・プロセスグループの番号も兼ねる。複製ではNone
    pub fn pid(&self) -> Option<u32> {
        match &self.backend {
            Backend::Pty(pty) => Some(pty.pid()),
            Backend::Remote(_) => None,
        }
    }

    /// サーバーの端末の複製か
    pub fn is_replica(&self) -> bool {
        matches!(self.backend, Backend::Remote(_))
    }

    /// 複製の端末をスナップショットから作り直す。スクロールバックの上限とセルの寸法は今の端末から
    /// 引き継ぐ。既定の色・前の端末に付けた印（[`vt::Anchor`]）は引き継がないので、呼び出し側が付け直す
    pub fn restore(&mut self, snapshot: &[u8]) -> Result<(), String> {
        let mut term = vt::Terminal::restore(
            snapshot,
            self.term.scrollback_limit(),
            terminal_sink(&self.queue),
        )?;
        let (cols, rows) = term.size();
        term.resize(cols, rows, self.term.cell_size())?;
        // 前の端末が積んだ出来事は、もう画面に無いものを指す
        take_events(&self.queue);
        self.term = term;
        Ok(())
    }

    /// サーバーの正本の大きさの変化に複製を合わせる。セルの寸法は手元のまま
    pub fn follow_resize(&mut self, cols: u16, rows: u16) -> Result<(), String> {
        let cell = self.term.cell_size();
        self.term.resize(cols, rows, cell)
    }

    /// エミュレータへ流し込み、PTYへの返事を送って（複製なら捨てて）、残りの出来事を返す
    pub fn feed(&mut self, data: &[u8]) -> Vec<vt::Event> {
        self.term.write(data);
        let mut out = Vec::new();
        for e in take_events(&self.queue) {
            match e {
                vt::Event::WritePty(bytes) => self.reply(&bytes),
                other => out.push(other),
            }
        }
        out
    }

    pub fn send(&self, data: &str) {
        self.send_bytes(data.as_bytes());
    }

    /// 入力の送り先（PTYかサーバー）へ書く
    pub fn send_bytes(&self, data: &[u8]) {
        if data.is_empty() {
            return;
        }
        match &self.backend {
            Backend::Pty(pty) => pty.write(data),
            Backend::Remote(send) => send(data),
        }
    }

    /// 端末への問い合わせへの返事。正本だけが返す
    fn reply(&self, data: &[u8]) {
        if let Backend::Pty(pty) = &self.backend
            && !data.is_empty()
        {
            pty.write(data);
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

    /// 桁数・行数が変わっていれば端末とPTYへ伝え、変わったかを返す。
    ///
    /// 複製の桁数・行数はサーバーの正本に従う（[`Session::follow_resize`]）ので、ここではセルの寸法
    /// だけを変え、falseを返す。手元で先に変えると、前の大きさで出た出力を新しい大きさへ流し込んで食い違う
    pub fn fit(&mut self, cols: u16, rows: u16, cell: vt::CellSize) -> bool {
        let Backend::Pty(pty) = &self.backend else {
            let (c, r) = self.term.size();
            let _ = self.term.resize(c, r, cell);
            return false;
        };
        let changed = self.term.size() != (cols, rows);
        // セルの寸法（ピクセル単位の報告に使う）だけが変わることもあるので、端末へは必ず伝える
        let _ = self.term.resize(cols, rows, cell);
        if changed {
            let _ = pty.resize(PtySize { cols, rows });
        }
        self.flush_replies();
        changed
    }

    /// シェルを止める。複製では何もしない（シェルはサーバーのもの）
    pub fn kill(&self) {
        if let Backend::Pty(pty) = &self.backend {
            pty.kill();
        }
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
                vt::Event::WritePty(bytes) => self.reply(&bytes),
                other => rest.push(other),
            }
        }
        self.queue
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .splice(0..0, rest);
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;

    use super::*;

    /// 正本の代わりの端末に`data`を流し込み、そのスナップショットを返す
    fn snapshot_of(cols: u16, rows: u16, data: &[u8]) -> Vec<u8> {
        let mut canon = vt::Terminal::new(cols, rows, SCROLLBACK, |_| {}).unwrap();
        canon.track_continuation();
        canon.write(data);
        canon.snapshot().unwrap()
    }

    fn replica() -> (Session, mpsc::Receiver<Vec<u8>>) {
        let (tx, rx) = mpsc::channel();
        let s = Session::replica(80, 24, None, move |data| {
            let _ = tx.send(data.to_vec());
        })
        .unwrap();
        (s, rx)
    }

    #[test]
    fn replica_sends_input_but_drops_query_replies() {
        let (mut s, rx) = replica();
        assert!(s.is_replica());
        s.type_in(b"ls\r");
        assert_eq!(rx.try_recv().unwrap(), b"ls\r");
        // DSR（カーソル位置の問い合わせ）への返事は正本が返す
        s.feed(b"\x1b[6n");
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn replica_restores_snapshot_keeping_cell_size_and_scrollback_limit() {
        let (mut s, _rx) = replica();
        s.term.set_scrollback_limit(500);
        let cell = vt::CellSize {
            width: 9,
            height: 20,
        };
        assert!(!s.fit(100, 40, cell));
        // 複製の桁数・行数は正本に従うので、fitでは変わらない
        assert_eq!(s.term.size(), (80, 24));

        s.restore(&snapshot_of(60, 10, b"hello\r\n")).unwrap();
        assert_eq!(s.term.size(), (60, 10));
        assert_eq!(s.term.cell_size(), cell);
        assert_eq!(s.term.scrollback_limit(), 500);
        s.feed(b"world");
        assert!(s.term.text().contains("hello\nworld"), "{}", s.term.text());

        s.follow_resize(30, 5).unwrap();
        assert_eq!(s.term.size(), (30, 5));
        assert_eq!(s.term.cell_size(), cell);
    }
}
