//! サーバーが持つ端末（PTY＋libghostty-vtの正本）。端末ごとに専用のスレッドを立て、
//! PTYの出力の流し込み・スナップショットの書き出し・クライアントへの配信をそこで順に行う。
//! 重い出力の解釈でメインループ（JS）を止めないためと、スナップショットと通し番号を食い違わせないため。
//!
//! 端末への問い合わせ（DSRなど）への返事は、ここで正本が返す（ADR 0012）

use std::{
    sync::mpsc::{self, Receiver, Sender},
    thread,
};

use niwaterm_term::{
    Session, SpawnOptions,
    pty::PtyEvent,
    vt::{self, SemanticPromptKind},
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
    Resize { cols: u16, rows: u16 },
    Attach { channel: u32, writer: ConnWriter },
    Detach { conn: u64, channel: u32 },
    DetachConn { conn: u64 },
    Resync { conn: u64, channel: u32 },
    Drained { conn: u64 },
    Kill,
}

/// 端末のスレッドへの口。捨てても端末は止まらない（止めるのは[`Terminal::kill`]）
pub struct Terminal {
    tx: Sender<Msg>,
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
                        let _ = started_tx.send(Ok(()));
                        Runner {
                            session,
                            seq: 0,
                            attachments: Vec::new(),
                            notify: Box::new(notify),
                        }
                        .run(&rx);
                    }
                    Err(e) => {
                        let _ = started_tx.send(Err(e));
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        started
            .recv()
            .map_err(|_| "terminal thread ended before starting".to_owned())??;
        Ok(Self { tx })
    }

    fn post(&self, msg: Msg) {
        let _ = self.tx.send(msg);
    }

    pub fn input(&self, data: Vec<u8>) {
        self.post(Msg::Input(data));
    }

    pub fn resize(&self, cols: u16, rows: u16) {
        self.post(Msg::Resize { cols, rows });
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

struct Runner {
    session: Session,
    /// これまでに流し込んだ出力のバイト数（次の出力の先頭の通し番号）
    seq: u64,
    attachments: Vec<Attachment>,
    notify: Box<dyn FnMut(Notice) + Send>,
}

impl Runner {
    fn run(mut self, rx: &Receiver<Msg>) {
        while let Ok(msg) = rx.recv() {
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
                    return;
                }
                Msg::Input(data) => self.session.send_bytes(&data),
                Msg::Resize { cols, rows } => {
                    self.session.fit(
                        cols,
                        rows,
                        vt::CellSize {
                            width: 8,
                            height: 18,
                        },
                    );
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
                Msg::Kill => self.session.kill(),
            }
        }
    }

    fn output(&mut self, data: &[u8]) {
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
                // クリップボード・同期出力はクライアントの複製が同じ出力から読み取る
                vt::Event::ClipboardWrite(_)
                | vt::Event::RenderHold(_)
                | vt::Event::WritePty(_) => {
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
