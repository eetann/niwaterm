//! サーバーが持つ端末（PTY＋libghostty-vtの正本）。端末ごとに専用のスレッドを立て、
//! PTYの出力の流し込み・スナップショットの書き出し・クライアントへの配信をそこで順に行う。
//! 重い出力の解釈でメインループ（JS）を止めないためと、スナップショットと通し番号を食い違わせないため。
//!
//! 端末への問い合わせ（DSRなど）への返事は、ここで正本が返す（ADR 0012）

use std::{
    cell::RefCell,
    collections::HashMap,
    rc::Rc,
    sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender},
    thread,
    time::{Duration, Instant},
};

use niwaterm_term::{
    Session, SpawnOptions,
    pty::PtyEvent,
    vt::{self, Capture, SemanticPromptKind},
};

use crate::{conn::ConnWriter, frame, stream::ServerMessage};

/// 書き込み待ちがこれを超えたクライアントには出力を送らず、捌けてからスナップショットで合わせ直す
const LAG_LIMIT: usize = 8 * 1024 * 1024;

/// スナップショットを分けて送るときの1フレームの大きさ
const SNAPSHOT_CHUNK: usize = 1024 * 1024;

/// 端末からメインループ（JS）へ知らせること
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Notice {
    Title(String),
    Pwd(String),
    Bell,
    /// OSC 52でアプリがクリップボードへ書いた文字
    Clipboard(String),
    Prompt {
        kind: SemanticPromptKind,
        command: String,
        exit_code: Option<i32>,
    },
    /// シェルが終わった。これが最後の知らせで、端末のスレッドも終わる
    Exit(Option<i32>),
}

impl Notice {
    /// `__niwaServer.terminal`へ渡すJSON（js/host.d.tsの`TerminalEvent`）
    pub fn to_json(&self) -> serde_json::Value {
        use serde_json::json;
        match self {
            Self::Title(title) => json!({ "type": "title", "title": title }),
            Self::Pwd(pwd) => json!({ "type": "pwd", "pwd": pwd }),
            Self::Bell => json!({ "type": "bell" }),
            Self::Clipboard(text) => json!({ "type": "clipboard", "text": text }),
            Self::Prompt {
                kind,
                command,
                exit_code,
            } => json!({
                "type": "prompt",
                "kind": prompt_kind(*kind),
                "command": command,
                "exitCode": exit_code,
            }),
            Self::Exit(code) => json!({ "type": "exit", "code": code }),
        }
    }
}

fn prompt_kind(kind: SemanticPromptKind) -> &'static str {
    match kind {
        SemanticPromptKind::PromptStart => "promptStart",
        SemanticPromptKind::InputStart => "inputStart",
        SemanticPromptKind::OutputStart => "outputStart",
        SemanticPromptKind::CommandEnd => "commandEnd",
    }
}

enum Msg {
    Pty(PtyEvent),
    Input(Vec<u8>),
    /// 貼り付け（bracketed pasteが有効なら囲む）
    Paste(String),
    /// シェルが入力を受け取れるようになってから流すコマンド
    RunWhenReady {
        command: String,
        timeout: Duration,
    },
    /// PTYを経由せず画面へ直接書く文字（出力と同じく複製へも流す）
    Notice(Vec<u8>),
    SetScrollback(u64),
    Capture {
        lines: Capture,
        reply: SyncSender<String>,
    },
    Resize {
        cols: u16,
        rows: u16,
        cell: vt::CellSize,
    },
    Attach {
        channel: u32,
        writer: ConnWriter,
    },
    Detach {
        conn: u64,
        channel: u32,
    },
    DetachConn {
        conn: u64,
    },
    Resync {
        conn: u64,
        channel: u32,
    },
    Drained {
        conn: u64,
    },
    Kill,
}

/// 動いている端末。イベントループと、JSの宿主関数（同期で答える`captureTerminal`）が共有する
pub type Terminals = Rc<RefCell<HashMap<String, Terminal>>>;

/// 端末のスレッドへの口。捨てても端末は止まらない（止めるのは[`Terminal::kill`]）
pub struct Terminal {
    tx: Sender<Msg>,
    pid: u32,
}

impl Terminal {
    /// シェルを起動し、端末のスレッドを立てる。`notify`は端末のスレッドから呼ばれる
    pub fn spawn(
        name: String,
        options: SpawnOptions,
        notify: impl FnMut(Notice) + Send + 'static,
    ) -> Result<Self, String> {
        let (tx, rx) = mpsc::channel();
        let (started_tx, started) = mpsc::sync_channel(1);
        let pty_tx = tx.clone();
        thread::Builder::new()
            .name(format!("term-{name}"))
            .spawn(move || {
                let session = Session::spawn(options, move |e| {
                    let _ = pty_tx.send(Msg::Pty(e));
                });
                match session {
                    Ok(mut session) => {
                        // 書きかけのエスケープシーケンスの途中でもスナップショットを書き出せるようにする。
                        // PTYの出力はこのスレッドが流し込むので、まだ何も流れていない
                        session.term.track_continuation();
                        let _ = started_tx.send(Ok(session.pid().unwrap_or_default()));
                        Runner {
                            session,
                            seq: 0,
                            attachments: Vec::new(),
                            notify: Box::new(notify),
                            ready: ReadyQueue::default(),
                        }
                        .run(&rx);
                    }
                    Err(e) => {
                        let _ = started_tx.send(Err(e));
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        let pid = started
            .recv()
            .map_err(|_| "terminal thread ended before starting".to_owned())??;
        Ok(Self { tx, pid })
    }

    /// シェルのプロセスID（Unixではプロセスグループ・セッションの番号も兼ねる）
    pub fn pid(&self) -> u32 {
        self.pid
    }

    fn post(&self, msg: Msg) {
        let _ = self.tx.send(msg);
    }

    pub fn input(&self, data: Vec<u8>) {
        self.post(Msg::Input(data));
    }

    pub fn paste(&self, text: String) {
        self.post(Msg::Paste(text));
    }

    /// シェルの起動を待ってから`command`を流す。`timeout`を過ぎたら待たずに流す
    pub fn run_when_ready(&self, command: String, timeout: Duration) {
        self.post(Msg::RunWhenReady { command, timeout });
    }

    pub fn notice(&self, text: Vec<u8>) {
        self.post(Msg::Notice(text));
    }

    pub fn set_scrollback(&self, lines: u64) {
        self.post(Msg::SetScrollback(lines));
    }

    /// 正本から文字を取り出す。端末のスレッドの答えを待つ
    pub fn capture(&self, lines: Capture) -> String {
        let (reply, answer) = mpsc::sync_channel(1);
        self.post(Msg::Capture { lines, reply });
        answer.recv().unwrap_or_default()
    }

    pub fn resize(&self, cols: u16, rows: u16, cell: vt::CellSize) {
        self.post(Msg::Resize { cols, rows, cell });
    }

    /// `writer`の接続の`channel`へ、スナップショットとそれ以降の出力を流し始める
    pub fn attach(&self, channel: u32, writer: ConnWriter) {
        self.post(Msg::Attach { channel, writer });
    }

    pub fn detach(&self, conn: u64, channel: u32) {
        self.post(Msg::Detach { conn, channel });
    }

    /// 接続が切れた
    pub fn detach_conn(&self, conn: u64) {
        self.post(Msg::DetachConn { conn });
    }

    /// スナップショットを送り直す
    pub fn resync(&self, conn: u64, channel: u32) {
        self.post(Msg::Resync { conn, channel });
    }

    /// 接続の書き込み待ちが捌けた
    pub fn drained(&self, conn: u64) {
        self.post(Msg::Drained { conn });
    }

    /// シェルを止める。終わったら[`Notice::Exit`]が届く
    pub fn kill(&self) {
        self.post(Msg::Kill);
    }
}

struct Attachment {
    writer: ConnWriter,
    channel: u32,
    /// 遅れすぎて出力を送っていない。捌けたらスナップショットで合わせ直す
    lagging: bool,
    /// 最後に送ったスナップショットの大きさ。スナップショット自体が大きいときに、それを積んだだけで
    /// 遅れと見なして送り直し続けないよう、遅れの判定をそのぶん緩める
    snapshot_len: usize,
}

impl Attachment {
    fn is(&self, conn: u64, channel: u32) -> bool {
        self.writer.conn == conn && self.channel == channel
    }
}

/// 出力が途切れてからこれだけ待って、シェルの初期化が落ち着いたとみなす。初期化の出力は数回に分かれて届くため、
/// 最初の出力ではなく落ち着いた時点を待つ
const READY_QUIET: Duration = Duration::from_millis(150);
/// 落ち着いた後もbracketed paste（DEC 2004）が無効なら、有効になるのをこれだけ待ち直す。シェルは行編集の
/// 開始時に有効にするので、有効＝コマンドを受け取れる合図になる。使わないシェル（PowerShellなど）は待ち切って流す
const READY_BRACKETED_WAIT: Duration = Duration::from_millis(1000);
const READY_RECHECK: Duration = Duration::from_millis(50);
/// bracketed paste（DEC 2004）
const MODE_BRACKETED_PASTE: u16 = 2004;

/// シェルが入力を受け取れるようになるまで、流すコマンドを溜めておく
#[derive(Default)]
struct ReadyQueue {
    pending: Vec<String>,
    /// 一度流したら、以降のコマンドは待たずに流す
    flushed: bool,
    /// 出力が来ない・出力が続き続けるシェルでも、ここで流す
    deadline: Option<Instant>,
    quiet_at: Option<Instant>,
    bracketed_wait_since: Option<Instant>,
}

impl ReadyQueue {
    fn push(&mut self, command: String, timeout: Duration, now: Instant) {
        self.pending.push(command);
        self.deadline.get_or_insert(now + timeout);
    }

    fn on_output(&mut self, now: Instant) {
        if self.pending.is_empty() {
            return;
        }
        self.quiet_at = Some(now + READY_QUIET);
        self.bracketed_wait_since = None;
    }

    /// 次に[`ReadyQueue::due`]を見る時刻
    fn next_wake(&self) -> Option<Instant> {
        if self.pending.is_empty() {
            return None;
        }
        match (self.deadline, self.quiet_at) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        }
    }

    /// 流す時が来ていれば、溜めたコマンドを返す。`bracketed`は今bracketed pasteが有効か
    fn due(&mut self, now: Instant, bracketed: bool) -> Vec<String> {
        if self.pending.is_empty() {
            return Vec::new();
        }
        let past_deadline = self.deadline.is_some_and(|d| d <= now);
        let quiet = self.quiet_at.is_some_and(|q| q <= now);
        if !past_deadline && quiet && !bracketed {
            let since = *self.bracketed_wait_since.get_or_insert(now);
            if now - since < READY_BRACKETED_WAIT {
                self.quiet_at = Some(now + READY_RECHECK);
                return Vec::new();
            }
        }
        if !past_deadline && !quiet {
            return Vec::new();
        }
        self.flushed = true;
        self.deadline = None;
        self.quiet_at = None;
        std::mem::take(&mut self.pending)
    }
}

struct Runner {
    session: Session,
    /// これまでに流し込んだ出力のバイト数（次の出力の先頭の通し番号）
    seq: u64,
    attachments: Vec<Attachment>,
    notify: Box<dyn FnMut(Notice) + Send>,
    ready: ReadyQueue,
}

impl Runner {
    fn run(mut self, rx: &Receiver<Msg>) {
        // シェルが終わっても、閉じられるまでは画面を残す（終了の案内を書き足し、画面を取れるように）
        let mut exited = false;
        let mut killed = false;
        loop {
            let msg = match self.ready.next_wake() {
                Some(at) => match rx.recv_timeout(at.saturating_duration_since(Instant::now())) {
                    Ok(msg) => msg,
                    Err(RecvTimeoutError::Timeout) => {
                        self.flush_ready();
                        continue;
                    }
                    Err(RecvTimeoutError::Disconnected) => return,
                },
                None => match rx.recv() {
                    Ok(msg) => msg,
                    Err(_) => return,
                },
            };
            match msg {
                Msg::Pty(PtyEvent::Output(data)) => self.output(&data),
                Msg::Pty(PtyEvent::Exit(code)) => {
                    // 遅れているクライアントへは、捌けるのを待たずに最後の画面を送る。端末のスレッドは
                    // ここで終わり、捌けた知らせを受け取れないため
                    for i in 0..self.attachments.len() {
                        if self.attachments[i].lagging {
                            self.send_snapshot(i);
                        }
                    }
                    let payload = ServerMessage::Exit(code).encode();
                    for a in &self.attachments {
                        a.writer.send(a.channel, &payload);
                    }
                    (self.notify)(Notice::Exit(code));
                    if killed {
                        return;
                    }
                    exited = true;
                    self.ready = ReadyQueue::default();
                }
                Msg::Input(_) | Msg::Paste(_) | Msg::RunWhenReady { .. } if exited => {}
                Msg::Input(data) => self.session.send_bytes(&data),
                Msg::Resize { cols, rows, cell } => {
                    if self.session.fit(cols, rows, cell) {
                        self.send_resize(cols, rows);
                    }
                }
                Msg::Paste(text) => {
                    let bytes = self.session.term.encode_paste(&text);
                    self.session.send_bytes(&bytes);
                }
                Msg::RunWhenReady { command, timeout } => {
                    if self.ready.flushed {
                        self.run_command(&command);
                    } else {
                        self.ready.push(command, timeout, Instant::now());
                    }
                }
                Msg::Notice(text) => self.output(&text),
                Msg::SetScrollback(lines) => self.session.term.set_scrollback_limit(lines),
                Msg::Capture { lines, reply } => {
                    let _ = reply.send(self.session.term.capture(lines));
                }
                Msg::Attach { channel, writer } => {
                    let conn = writer.conn;
                    self.attachments.retain(|a| !a.is(conn, channel));
                    self.attachments.push(Attachment {
                        writer,
                        channel,
                        lagging: false,
                        snapshot_len: 0,
                    });
                    let i = self.attachments.len() - 1;
                    self.send_snapshot(i);
                }
                Msg::Detach { conn, channel } => self.attachments.retain(|a| !a.is(conn, channel)),
                Msg::DetachConn { conn } => self.attachments.retain(|a| a.writer.conn != conn),
                Msg::Resync { conn, channel } => {
                    if let Some(i) = self.attachments.iter().position(|a| a.is(conn, channel)) {
                        self.send_snapshot(i);
                    }
                }
                Msg::Drained { conn } => {
                    for i in 0..self.attachments.len() {
                        let a = &self.attachments[i];
                        if a.lagging && a.writer.conn == conn {
                            self.send_snapshot(i);
                        }
                    }
                }
                // 閉じた。シェルが動いていれば止め、終わるのを待ってから抜ける
                Msg::Kill if exited => return,
                Msg::Kill => {
                    killed = true;
                    self.session.kill();
                }
            }
        }
    }

    /// 溜めたコマンドのうち、流す時が来たものを流す
    fn flush_ready(&mut self) {
        let bracketed = self.session.term.dec_mode(MODE_BRACKETED_PASTE);
        for command in self.ready.due(Instant::now(), bracketed) {
            self.run_command(&command);
        }
    }

    /// 1行ずつ「貼り付け＋Enter」で送る。行編集のフックが文字ごとに走らず、長いコマンドも一気に入る
    fn run_command(&mut self, command: &str) {
        for line in command.split('\n') {
            let bytes = self.session.term.encode_paste(line);
            self.session.send_bytes(&bytes);
            self.session.send_bytes(b"\r");
        }
    }

    fn output(&mut self, data: &[u8]) {
        self.ready.on_output(Instant::now());
        for e in self.session.feed(data) {
            let notice = match e {
                vt::Event::TitleChanged(title) => Notice::Title(title),
                vt::Event::PwdChanged(pwd) => Notice::Pwd(pwd),
                vt::Event::Bell => Notice::Bell,
                vt::Event::SemanticPrompt(p) => Notice::Prompt {
                    kind: p.kind,
                    command: p.command,
                    exit_code: p.exit_code,
                },
                // クリップボードは最後に操作したGUIのPCへだけ書くので、複製ではなく正本で受けて回す
                vt::Event::ClipboardWrite(bytes) => {
                    Notice::Clipboard(String::from_utf8_lossy(&bytes).into_owned())
                }
                // 同期出力はクライアントの複製が同じ出力から読み取る
                vt::Event::RenderHold(_) | vt::Event::WritePty(_) => {
                    continue;
                }
            };
            (self.notify)(notice);
        }
        let seq = self.seq;
        self.seq += data.len() as u64;
        for i in 0..self.attachments.len() {
            let a = &mut self.attachments[i];
            if a.lagging {
                continue;
            }
            if a.writer.queued() > LAG_LIMIT.max(a.snapshot_len * 2) {
                a.lagging = true;
                if a.writer.want_drain() {
                    self.send_snapshot(i);
                }
                continue;
            }
            send_output(a, seq, data);
        }
    }

    /// 複製へ、出力の並びのこの位置で大きさを変えさせる。遅れているクライアントは、合わせ直す
    /// スナップショットに新しい大きさが入るので送らない
    fn send_resize(&self, cols: u16, rows: u16) {
        let payload = ServerMessage::Resize {
            seq: self.seq,
            cols,
            rows,
        }
        .encode();
        for a in self.attachments.iter().filter(|a| !a.lagging) {
            a.writer.send(a.channel, &payload);
        }
    }

    /// 今の正本のスナップショットを送る。以降の出力はこの時点の通し番号から続く
    fn send_snapshot(&mut self, i: usize) {
        let snapshot = match self.session.term.snapshot() {
            Ok(s) => s,
            Err(e) => {
                eprintln!("[niwaterm-server] snapshot failed: {e}");
                return;
            }
        };
        let a = &mut self.attachments[i];
        a.lagging = false;
        a.snapshot_len = snapshot.len();
        a.writer.send(
            a.channel,
            &ServerMessage::SnapshotBegin {
                seq: self.seq,
                length: snapshot.len() as u64,
            }
            .encode(),
        );
        for chunk in snapshot.chunks(SNAPSHOT_CHUNK) {
            a.writer
                .send(a.channel, &ServerMessage::SnapshotData(chunk).encode());
        }
    }
}

fn send_output(a: &Attachment, seq: u64, data: &[u8]) {
    let mut seq = seq;
    for chunk in data.chunks(frame::MAX_PAYLOAD - ServerMessage::OUTPUT_HEADER) {
        a.writer.send(
            a.channel,
            &ServerMessage::Output { seq, data: chunk }.encode(),
        );
        seq += chunk.len() as u64;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: Duration = Duration::from_millis(1);

    #[test]
    fn ready_queue_waits_for_quiet_output_and_bracketed_paste() {
        let t0 = Instant::now();
        let mut q = ReadyQueue::default();
        q.push("ls".into(), Duration::from_secs(5), t0);
        // 出力が来るまでは期限まで待つ
        assert_eq!(q.next_wake(), Some(t0 + Duration::from_secs(5)));
        q.on_output(t0);
        assert_eq!(q.next_wake(), Some(t0 + READY_QUIET));
        assert!(q.due(t0 + 100 * MS, true).is_empty());
        // 落ち着いてもbracketed pasteが無効なら待ち直す
        assert!(q.due(t0 + READY_QUIET, false).is_empty());
        assert_eq!(q.next_wake(), Some(t0 + READY_QUIET + READY_RECHECK));
        // 有効になったら流す
        assert_eq!(q.due(t0 + READY_QUIET + READY_RECHECK, true), vec!["ls"]);
        assert!(q.flushed);
        assert_eq!(q.next_wake(), None);
    }

    #[test]
    fn ready_queue_gives_up_waiting_for_bracketed_paste() {
        let t0 = Instant::now();
        let mut q = ReadyQueue::default();
        q.push("ls".into(), Duration::from_secs(5), t0);
        q.on_output(t0);
        let quiet = t0 + READY_QUIET;
        assert!(q.due(quiet, false).is_empty());
        assert_eq!(q.due(quiet + READY_BRACKETED_WAIT, false), vec!["ls"]);
    }

    #[test]
    fn ready_queue_flushes_at_the_deadline_without_output() {
        let t0 = Instant::now();
        let mut q = ReadyQueue::default();
        q.push("a".into(), Duration::from_secs(5), t0);
        q.push("b".into(), Duration::from_secs(60), t0);
        assert!(q.due(t0 + Duration::from_secs(4), false).is_empty());
        assert_eq!(q.due(t0 + Duration::from_secs(5), false), vec!["a", "b"]);
    }
}
