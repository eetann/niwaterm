//! サーバーのイベントループ。
//!
//! 接続ごとに読み取りと書き込みのスレッドを持ち、読んだフレームは[`Event`]としてメインスレッドへ送る。
//! QuickJSはスレッドをまたげないので、JSを呼ぶのはメインスレッドだけにする。端末は端末ごとの
//! スレッド（[`Terminal`]）が持ち、クライアントの入力はメインスレッドがそこへ振り分ける。

use std::{
    cmp::Reverse,
    collections::{BinaryHeap, HashMap},
    net::TcpListener,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
    },
    thread,
    time::{Duration, Instant},
};

use niwaterm_term::SpawnOptions;
use serde_json::Value;

use crate::{
    bridge,
    conn::ConnWriter,
    frame::{self, CONTROL_CHANNEL},
    handshake::{self, Answer, ServerInfo},
    js::{Command, JsHost, TerminalOp},
    process,
    process_record::{self, ProcessRecord},
    remote::{self, Remote},
    socket::{Listener, Stream},
    stream::{ClientMessage, ServerMessage},
    terminal::{Notice, Terminal, Terminals},
};

/// JSの`HostPlatform`（packages/core/host-platform.ts）
const PLATFORM: &str = if cfg!(windows) {
    "win32"
} else if cfg!(target_os = "macos") {
    "darwin"
} else {
    "linux"
};

/// 終わる前に、接続へ積んだものを書き切るのを待つ上限。読まないクライアントに終了を止めさせない
const EXIT_FLUSH: Duration = Duration::from_secs(1);

pub struct Options {
    pub socket: PathBuf,
    /// 設定ファイル（niwaterm.config.ts）。無ければ設定を読まない
    pub config: Option<PathBuf>,
    /// ワークスペースの状態（workspaces.json）を置くディレクトリ。無ければ保存も復元もしない
    pub state_dir: Option<PathBuf>,
    /// CLIへの応答で名乗るアプリ名（`niwaterm-wip`など）。CLIは狙ったインスタンスか確かめる
    pub app_variant: String,
    /// WSLから繋ぐためのTCPブリッジも待ち受ける（[`bridge`]）。実ポートは状態ディレクトリの`bridge-port`へ書く
    pub bridge: bool,
    pub info: ServerInfo,
    /// サーバーのJS（バンドル済み）
    pub script: String,
}

/// 接続を受けた待ち受け
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Origin {
    /// 状態ディレクトリのunix socket。OSのファイルの権限で守られている
    Socket,
    /// WSL向けのTCPブリッジ。helloにトークンを求める
    Bridge,
    /// tailnetの待ち受け（[`remote`]）。持ち主を確かめてから渡される
    Tailnet,
}

impl Origin {
    /// ホストPCの外から繋いできたか。外からは止めると起動し直せないので、サーバーの停止を断る
    fn is_remote(self) -> bool {
        match self {
            Origin::Socket | Origin::Bridge => false,
            Origin::Tailnet => true,
        }
    }
}

enum Event {
    Connected {
        conn: u64,
        writer: ConnWriter,
        origin: Origin,
    },
    Frame {
        conn: u64,
        frame: frame::Frame,
    },
    Disconnected {
        conn: u64,
    },
    /// 接続の書き込み待ちが捌けた（[`ConnWriter::want_drain`]）
    Drained {
        conn: u64,
    },
    Terminal {
        id: String,
        notice: Notice,
    },
    /// `runProcess`で動かした子プロセスが終わった
    Process {
        id: u64,
        result: String,
    },
    /// tailnetの待ち受けを開くのを試し終えた（[`remote::run_attempt`]）
    Remote {
        attempt: u64,
        result: Result<remote::Opened, String>,
    },
}

struct Connection {
    writer: ConnWriter,
    origin: Origin,
    /// helloを受けてwelcomeを返したか
    ready: bool,
}

/// 待ち受けを始め、`ready`を呼んでからイベントループを回す。待ち受けに失敗したら返る
pub fn run(options: Options, ready: impl FnOnce()) -> Result<(), String> {
    let js_options = serde_json::json!({
        "config": options.config.as_ref().map(|p| p.to_string_lossy()),
        "packageEntry": niwaterm_config_vm::package_entry().map(|p| p.to_string_lossy().into_owned()),
        "stateDir": options.state_dir.as_ref().map(|p| p.to_string_lossy()),
        "platform": PLATFORM,
        "homeDir": std::env::home_dir().map(|p| p.to_string_lossy().into_owned()),
        "appVariant": options.app_variant,
        "pid": std::process::id(),
        "version": options.info.server,
        "socket": std::path::absolute(&options.socket).unwrap_or_else(|_| options.socket.clone()).to_string_lossy(),
    });
    let terminals = Terminals::default();
    let host = JsHost::new(&options.script, &js_options, &terminals)?;
    let listener = Listener::bind(&options.socket)
        .map_err(|e| format!("cannot listen on {}: {e}", options.socket.display()))?;
    let _socket_file = SocketFile(options.socket.clone());
    // 待ち受けを奪えたので、前のサーバーはもう居ないか応答しない。前のサーバーが落ちて残したものを片付ける
    if let Some(dir) = &options.state_dir {
        process_record::reap_leftovers(dir);
    }
    let record = ProcessRecord::new(options.state_dir.clone());
    let bridge = if options.bridge {
        bridge::listen(options.state_dir.as_deref(), &mut |m| {
            eprintln!("[niwaterm-server] {m}")
        })
    } else {
        None
    };
    let cli_env = cli_env(&options, bridge.as_ref());
    let (events, rx) = mpsc::channel();
    let next_conn = Arc::new(AtomicU64::new(0));
    {
        let events = events.clone();
        let next_conn = next_conn.clone();
        thread::Builder::new()
            .name("accept".into())
            .spawn(move || accept_loop(|| listener.accept(), Origin::Socket, &next_conn, &events))
            .map_err(|e| e.to_string())?;
    }
    for tcp in bridge.iter().flat_map(|b| &b.listeners) {
        let tcp: TcpListener = tcp.try_clone().map_err(|e| e.to_string())?;
        let events = events.clone();
        let next_conn = next_conn.clone();
        thread::Builder::new()
            .name("accept-tcp".into())
            .spawn(move || {
                accept_loop(
                    || tcp.accept().map(|(s, _)| Stream::from(s)),
                    Origin::Bridge,
                    &next_conn,
                    &events,
                );
            })
            .map_err(|e| e.to_string())?;
    }
    let accept: remote::Accept = {
        let events = events.clone();
        let next_conn = next_conn.clone();
        Arc::new(move |tcp| {
            let next = next_conn.fetch_add(1, Ordering::Relaxed) + 1;
            if let Err(e) =
                spawn_connection(next, Stream::from(tcp), Origin::Tailnet, events.clone())
            {
                eprintln!("[niwaterm-server] cannot start connection {next}: {e}");
            }
        })
    };
    let remote = Remote::new(
        options.state_dir.clone(),
        &options.app_variant,
        options.info.clone(),
        accept,
    );
    ready();
    let mut event_loop = Loop {
        host,
        cli_env,
        remote,
        info: options.info,
        bridge_token: bridge.as_ref().map(|b| b.token.clone()),
        events,
        connections: HashMap::new(),
        terminals,
        channels: HashMap::new(),
        tunnels: crate::tunnel::Tunnels::default(),
        timers: Timers::default(),
        record,
        last_typist: None,
        exiting: false,
    };
    if let Some(attempt) = event_loop.remote.resume() {
        event_loop.open_remote(attempt);
    }
    event_loop.run(&rx);
    Ok(())
}

/// 終わるときにソケットのファイルを消す（異常終了で残ったものは次の[`Listener::bind`]が片付ける）
struct SocketFile(PathBuf);

impl Drop for SocketFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// タブのシェルや子プロセスへ渡す、niwa CLIの接続先をこのサーバーへ固定する環境変数
/// （wipとdailyを同時に動かしたときの混線を防ぐ）。apps/cli/src/ipc-client.tsが読む
fn cli_env(options: &Options, bridge: Option<&bridge::Bridge>) -> Vec<(String, String)> {
    let socket = std::path::absolute(&options.socket).unwrap_or_else(|_| options.socket.clone());
    vec![
        (
            "NIWATERM_SOCKET".to_owned(),
            socket.to_string_lossy().into_owned(),
        ),
        (
            "NIWATERM_BRIDGE_PORT".to_owned(),
            bridge.map(|b| b.port.to_string()).unwrap_or_default(),
        ),
        (
            "NIWATERM_BRIDGE_TOKEN".to_owned(),
            bridge.map(|b| b.token.clone()).unwrap_or_default(),
        ),
        (
            "NIWATERM_APP_VARIANT".to_owned(),
            options.app_variant.clone(),
        ),
    ]
}

/// unix domain socketとTCPブリッジの待ち受けで、接続の番号を通しで振る
fn accept_loop(
    mut accept: impl FnMut() -> std::io::Result<Stream>,
    origin: Origin,
    next_conn: &AtomicU64,
    events: &Sender<Event>,
) {
    loop {
        let stream = match accept() {
            Ok(s) => s,
            Err(e) => {
                eprintln!("[niwaterm-server] accept failed: {e}");
                // 失敗し続ける待ち受け（ソケットを消された等）でCPUを使い切らない
                thread::sleep(Duration::from_millis(10));
                continue;
            }
        };
        let next = next_conn.fetch_add(1, Ordering::Relaxed) + 1;
        if let Err(e) = spawn_connection(next, stream, origin, events.clone()) {
            eprintln!("[niwaterm-server] cannot start connection {next}: {e}");
        }
    }
}

fn spawn_connection(
    conn: u64,
    stream: Stream,
    origin: Origin,
    events: Sender<Event>,
) -> std::io::Result<()> {
    let drained = events.clone();
    let writer = ConnWriter::spawn(conn, stream.try_clone()?, move || {
        let _ = drained.send(Event::Drained { conn });
    })?;
    if events
        .send(Event::Connected {
            conn,
            writer,
            origin,
        })
        .is_err()
    {
        return Ok(());
    }
    let mut reader = stream;
    thread::Builder::new()
        .name(format!("conn-{conn}-read"))
        .spawn(move || {
            loop {
                match frame::read(&mut reader) {
                    Ok(Some(frame)) => {
                        if events.send(Event::Frame { conn, frame }).is_err() {
                            return;
                        }
                    }
                    Ok(None) => break,
                    Err(e) => {
                        eprintln!("[niwaterm-server] connection {conn}: {e}");
                        if frame::is_http_request(&e) {
                            answer_old_cli(&mut reader);
                        }
                        break;
                    }
                }
            }
            reader.shutdown();
            let _ = events.send(Event::Disconnected { conn });
        })?;
    Ok(())
}

/// HTTPで話す古い`niwa`へ、読める文言で断る。古いCLIは応答の本文をそのままエラーとして出す
fn answer_old_cli(stream: &mut Stream) {
    use std::io::Write;
    // 要求を読み切ってから答える。読んでいないものを残して閉じると、Windowsは接続をリセットし、
    // 相手は書いた答えを受け取る前に切られる
    drain_http_request(stream);
    let body = "niwa CLIが古く、このniwatermのサーバーと話せません。niwatermと同じ版のniwaを使ってください\n";
    let response = format!(
        "HTTP/1.1 426 Upgrade Required\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

/// HTTPの要求の残り（ヘッダーの終わりと、Content-Lengthの本文）を読み捨てる。読む量には上限を設ける
fn drain_http_request(stream: &mut Stream) {
    use std::io::Read;
    const LIMIT: usize = 64 * 1024;
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let headers_end = loop {
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break i + 4;
        }
        if buf.len() > LIMIT {
            return;
        }
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
    };
    let headers = String::from_utf8_lossy(&buf[..headers_end]).to_ascii_lowercase();
    let length = headers
        .lines()
        .find_map(|l| l.strip_prefix("content-length:"))
        .and_then(|v| v.trim().parse::<usize>().ok())
        .unwrap_or(0)
        .min(LIMIT);
    let mut remaining = length.saturating_sub(buf.len() - headers_end);
    while remaining > 0 {
        let want = remaining.min(chunk.len());
        match stream.read(&mut chunk[..want]) {
            Ok(0) | Err(_) => return,
            Ok(n) => remaining -= n,
        }
    }
}

/// JSのタイマー。消されたものは期限が来たときに読み飛ばす
#[derive(Default)]
struct Timers {
    queue: BinaryHeap<Reverse<(Instant, u64)>>,
    /// 生きているタイマーの期限。置き換え・取り消しはここだけを書き換える
    live: HashMap<u64, Instant>,
}

impl Timers {
    fn set(&mut self, id: u64, after: Duration) {
        let at = Instant::now() + after;
        self.live.insert(id, at);
        self.queue.push(Reverse((at, id)));
    }

    fn clear(&mut self, id: u64) {
        self.live.remove(&id);
    }

    /// 次に生きているタイマーの期限
    fn next(&mut self) -> Option<Instant> {
        while let Some(Reverse((at, id))) = self.queue.peek().copied() {
            if self.live.get(&id) == Some(&at) {
                return Some(at);
            }
            self.queue.pop();
        }
        None
    }

    /// 期限が来たタイマーを1つ取り出す
    fn pop_due(&mut self, now: Instant) -> Option<u64> {
        let at = self.next()?;
        if at > now {
            return None;
        }
        let Reverse((_, id)) = self.queue.pop()?;
        self.live.remove(&id);
        Some(id)
    }
}

struct Loop {
    host: JsHost,
    /// 子プロセスへ足す環境変数（[`cli_env`]）。JSが渡す環境変数のほうが勝つ
    cli_env: Vec<(String, String)>,
    /// tailnetの待ち受け
    remote: Remote,
    info: ServerInfo,
    /// WSL向けのTCPブリッジで受けた接続に求めるトークン。ブリッジを開いていなければNone
    bridge_token: Option<String>,
    /// 端末のスレッドがメインループへ知らせるための口
    events: Sender<Event>,
    connections: HashMap<u64, Connection>,
    terminals: Terminals,
    /// 接続とチャネル番号から、そのチャネルに流している端末
    channels: HashMap<(u64, u32), String>,
    /// 接続先のホストの`localhost`への中継（[`crate::tunnel`]）
    tunnels: crate::tunnel::Tunnels,
    timers: Timers,
    /// 端末のシェルのpidの記録（[`process_record`]）
    record: ProcessRecord,
    /// 最後に端末へ入力してきた接続
    last_typist: Option<u64>,
    /// JSが終わりを頼んだ。今の出来事を処理し終えたらループを抜ける
    exiting: bool,
}

impl Loop {
    fn run(mut self, rx: &Receiver<Event>) {
        loop {
            let deadline = match (self.timers.next(), self.remote.retry_at()) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (a, b) => a.or(b),
            };
            let event = match deadline {
                Some(at) => match rx.recv_timeout(at.saturating_duration_since(Instant::now())) {
                    Ok(e) => Some(e),
                    Err(RecvTimeoutError::Timeout) => None,
                    Err(RecvTimeoutError::Disconnected) => return,
                },
                None => match rx.recv() {
                    Ok(e) => Some(e),
                    Err(_) => return,
                },
            };
            if let Some(event) = event {
                self.handle(event);
            }
            let now = Instant::now();
            while let Some(id) = self.timers.pop_due(now) {
                self.host.timer(id);
                self.apply_commands();
            }
            if let Some(attempt) = self.remote.retry_due(now) {
                self.open_remote(attempt);
            }
            if self.exiting {
                self.close_all();
                self.stop_terminals();
                return;
            }
        }
    }

    fn handle(&mut self, event: Event) {
        match event {
            Event::Connected {
                conn,
                writer,
                origin,
            } => {
                self.connections.insert(
                    conn,
                    Connection {
                        writer,
                        origin,
                        ready: false,
                    },
                );
            }
            Event::Frame { conn, frame } => self.frame(conn, frame),
            Event::Disconnected { conn } => {
                if self.last_typist == Some(conn) {
                    self.last_typist = None;
                }
                self.channels.retain(|(c, _), _| *c != conn);
                self.tunnels.close_conn(conn);
                for t in self.terminals.borrow().values() {
                    t.detach_conn(conn);
                }
                if let Some(c) = self.connections.remove(&conn)
                    && c.ready
                {
                    self.host.disconnected(conn);
                    self.apply_commands();
                }
            }
            Event::Drained { conn } => {
                for t in self.terminals.borrow().values() {
                    t.drained(conn);
                }
            }
            Event::Terminal { id, notice } => {
                // 終わったシェルのpidは、別のプロセスへ使い回されうる
                if matches!(notice, Notice::Exit(_)) {
                    self.record.remove(&id);
                }
                self.host.terminal(&id, &notice.to_json().to_string());
                self.apply_commands();
            }
            Event::Process { id, result } => {
                self.host.process(id, &result);
                self.apply_commands();
            }
            Event::Remote { attempt, result } => {
                let answers = self.remote.finish(attempt, result);
                self.answer_remote(answers);
            }
        }
    }

    /// tailnetの待ち受けを別のスレッドで開きに行く。結果は[`Event::Remote`]で届く
    fn open_remote(&self, attempt: remote::Attempt) {
        let events = self.events.clone();
        remote::run_attempt(attempt, move |attempt, result| {
            let _ = events.send(Event::Remote { attempt, result });
        });
    }

    /// `server.remote.*`の頼み（js/host.d.tsの`RemoteRequest`）
    fn remote_request(&mut self, id: u64, request: &str) {
        let request: Value = serde_json::from_str(request).unwrap_or(Value::Null);
        match request["op"].as_str() {
            Some("open") => {
                let port = request["port"].as_u64().and_then(|p| u16::try_from(p).ok());
                match self.remote.open(id, port) {
                    Ok(answer) => self.answer_remote(vec![(id, answer)]),
                    Err(attempt) => self.open_remote(attempt),
                }
            }
            Some("close") => {
                let (answer, cancelled) = self.remote.close();
                for c in self.connections.values() {
                    if c.origin == Origin::Tailnet {
                        c.writer.close();
                    }
                }
                self.answer_remote(cancelled);
                self.answer_remote(vec![(id, answer)]);
            }
            _ => self.answer_remote(vec![(id, self.remote.show())]),
        }
    }

    fn answer_remote(&mut self, answers: Vec<(u64, Value)>) {
        for (id, answer) in answers {
            self.host.remote(id, &answer.to_string());
            self.apply_commands();
        }
    }

    fn frame(&mut self, conn: u64, frame: frame::Frame) {
        let Some(c) = self.connections.get_mut(&conn) else {
            return;
        };
        if !c.ready {
            let token = match c.origin {
                Origin::Bridge => self.bridge_token.as_deref(),
                Origin::Socket | Origin::Tailnet => None,
            };
            let answer = if frame.channel == CONTROL_CHANNEL {
                handshake::answer(&frame.payload, &self.info, token)
            } else {
                handshake::answer(b"", &self.info, token)
            };
            match answer {
                Answer::Welcome { message, client } => {
                    c.ready = true;
                    c.writer
                        .send(CONTROL_CHANNEL, message.to_string().as_bytes());
                    eprintln!("[niwaterm-server] connection {conn}: {client} attached");
                    self.host.connected(conn, &client, c.origin.is_remote());
                    self.apply_commands();
                }
                Answer::Reject(message) => {
                    eprintln!("[niwaterm-server] connection {conn}: rejected: {message}");
                    c.writer
                        .send(CONTROL_CHANNEL, message.to_string().as_bytes());
                    c.writer.close();
                }
            }
            return;
        }
        if frame.channel != CONTROL_CHANNEL {
            self.stream(conn, frame);
            return;
        }
        match String::from_utf8(frame.payload) {
            Ok(text) => {
                self.host.message(conn, &text);
                self.apply_commands();
            }
            Err(_) => eprintln!("[niwaterm-server] connection {conn}: control frame is not UTF-8"),
        }
    }

    /// 端末のストリームのチャネルに届いたもの（入力・送り直しの依頼）
    fn stream(&mut self, conn: u64, frame: frame::Frame) {
        if niwaterm_protocol::tunnel::is_tunnel_channel(frame.channel) {
            if let Some(c) = self.connections.get(&conn) {
                self.tunnels
                    .message(conn, frame.channel, &frame.payload, &c.writer);
            }
            return;
        }
        let terminals = self.terminals.borrow();
        let Some(terminal) = self
            .channels
            .get(&(conn, frame.channel))
            .and_then(|id| terminals.get(id))
        else {
            // detachやシェルの終了と行き違いに届いたもの
            return;
        };
        let typed = match ClientMessage::decode(&frame.payload) {
            Ok(ClientMessage::Input(data)) => {
                terminal.input(data);
                true
            }
            Ok(ClientMessage::Resync) => {
                terminal.resync(conn, frame.channel);
                false
            }
            Err(e) => {
                eprintln!(
                    "[niwaterm-server] connection {conn}: channel {}: {e}",
                    frame.channel
                );
                false
            }
        };
        drop(terminals);
        // 打つたびにJSを呼ばないよう、打つ接続が替わったときだけ知らせる
        if typed && self.last_typist != Some(conn) {
            self.last_typist = Some(conn);
            self.host.typed(conn);
            self.apply_commands();
        }
    }

    /// 終わる前に、どの接続にも積んだものを書いてから切らせる。待つのは[`EXIT_FLUSH`]まで
    fn close_all(&self) {
        for c in self.connections.values() {
            c.writer.close();
        }
        let deadline = Instant::now() + EXIT_FLUSH;
        while Instant::now() < deadline && self.connections.values().any(|c| c.writer.queued() > 0)
        {
            thread::sleep(Duration::from_millis(10));
        }
    }

    /// 端末のシェルを止め、そのセッションが終わるのを猶予まで待って残りを止める。記録はそれから消す
    fn stop_terminals(&self) {
        for t in self.terminals.borrow().values() {
            t.kill();
        }
        process_record::finish_sessions(&self.record.sessions());
        self.record.clear();
    }

    fn apply_commands(&mut self) {
        for command in self.host.drain() {
            match command {
                Command::Exit => self.exiting = true,
                Command::Send { conn, text } => {
                    if let Some(c) = self.connections.get(&conn) {
                        c.writer.send(CONTROL_CHANNEL, text.as_bytes());
                    }
                }
                Command::Close { conn } => {
                    if let Some(c) = self.connections.get(&conn) {
                        c.writer.close();
                    }
                }
                Command::SetTimer { id, ms } => self.timers.set(id, Duration::from_millis(ms)),
                Command::ClearTimer { id } => self.timers.clear(id),
                Command::SpawnTerminal { id, options } => self.spawn_terminal(id, &options),
                // 閉じた端末。シェルが終わっていても、閉じられるまでは画面を残している
                Command::KillTerminal { id } => {
                    if let Some(t) = self.terminals.borrow_mut().remove(&id) {
                        t.kill();
                    }
                    self.record.remove(&id);
                    self.channels.retain(|_, t| *t != id);
                }
                Command::Terminal { id, op } => {
                    if let Some(t) = self.terminals.borrow().get(&id) {
                        match op {
                            TerminalOp::Write(data) => t.input(data),
                            TerminalOp::Paste(text) => t.paste(text),
                            TerminalOp::RunWhenReady {
                                command,
                                timeout_ms,
                            } => {
                                t.run_when_ready(command, Duration::from_millis(timeout_ms));
                            }
                            TerminalOp::Notice(text) => t.notice(text.into_bytes()),
                            TerminalOp::SetScrollback(lines) => t.set_scrollback(lines),
                            TerminalOp::Resize {
                                cols,
                                rows,
                                cell_width,
                                cell_height,
                            } => t.resize(
                                cols,
                                rows,
                                niwaterm_term::vt::CellSize {
                                    width: cell_width,
                                    height: cell_height,
                                },
                            ),
                        }
                    }
                }
                Command::AttachTerminal { conn, id, channel } => self.attach(conn, id, channel),
                Command::RunProcess { id, options } => {
                    let events = self.events.clone();
                    process::spawn(&options, &self.cli_env, move |result| {
                        let _ = events.send(Event::Process { id, result });
                    });
                }
                Command::Remote { id, request } => self.remote_request(id, &request),
                Command::DetachTerminal { conn, channel } => {
                    if let Some(id) = self.channels.remove(&(conn, channel))
                        && let Some(t) = self.terminals.borrow().get(&id)
                    {
                        t.detach(conn, channel);
                    }
                }
            }
        }
    }

    fn spawn_terminal(&mut self, id: String, options: &str) {
        let result = if self.terminals.borrow().contains_key(&id) {
            Err(format!("terminal {id} already exists"))
        } else {
            spawn_options(options).and_then(|mut options| {
                options.env.splice(0..0, self.cli_env.iter().cloned());
                let events = self.events.clone();
                let name = id.clone();
                Terminal::spawn(id.clone(), options, move |notice| {
                    let _ = events.send(Event::Terminal {
                        id: name.clone(),
                        notice,
                    });
                })
            })
        };
        let event = match result {
            Ok(terminal) => {
                self.record.add(&id, terminal.pid());
                self.terminals.borrow_mut().insert(id.clone(), terminal);
                serde_json::json!({ "type": "spawned" })
            }
            Err(message) => serde_json::json!({ "type": "spawnFailed", "message": message }),
        };
        // 結果を待っているJSへ返す。ここで呼ぶので、JSの頼みごとをもう一度取り出す
        self.host.terminal(&id, &event.to_string());
        self.apply_commands();
    }

    fn attach(&mut self, conn: u64, id: String, channel: u32) {
        let Some(c) = self.connections.get(&conn) else {
            return;
        };
        if channel == CONTROL_CHANNEL {
            return;
        }
        if let Some(old) = self.channels.remove(&(conn, channel))
            && let Some(t) = self.terminals.borrow().get(&old)
        {
            t.detach(conn, channel);
        }
        match self.terminals.borrow().get(&id) {
            Some(t) => {
                t.attach(channel, c.writer.clone());
                self.channels.insert((conn, channel), id);
            }
            // JSが知る前にシェルが終わっていた
            None => {
                c.writer.send(channel, &ServerMessage::Exit(None).encode());
            }
        }
    }
}

/// JSから届いた起動オプション（js/host.d.tsの`SpawnTerminalOptions`）
fn spawn_options(text: &str) -> Result<SpawnOptions, String> {
    let v: Value = serde_json::from_str(text).map_err(|e| format!("bad spawn options: {e}"))?;
    let size = |key: &str| -> Result<u16, String> {
        v[key]
            .as_u64()
            .and_then(|n| u16::try_from(n).ok())
            .filter(|n| *n > 0)
            .ok_or_else(|| format!("{key} must be a positive integer"))
    };
    let strings = |value: &Value| -> Option<Vec<String>> {
        value
            .as_array()?
            .iter()
            .map(|s| s.as_str().map(str::to_owned))
            .collect()
    };
    Ok(SpawnOptions {
        shell: v["shell"].as_str().map(str::to_owned),
        argv: strings(&v["argv"]).filter(|a| !a.is_empty()),
        cols: size("cols")?,
        rows: size("rows")?,
        cwd: v["cwd"].as_str().map(str::to_owned),
        env: v["env"]
            .as_object()
            .map(|env| {
                env.iter()
                    .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned())))
                    .collect()
            })
            .unwrap_or_default(),
        max_scrollback: v["scrollback"].as_u64(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timers_fire_in_order_and_skip_cleared_or_replaced() {
        let mut t = Timers::default();
        t.set(1, Duration::from_millis(0));
        t.set(2, Duration::from_millis(0));
        t.set(3, Duration::from_millis(0));
        t.clear(2);
        // 置き換えた古い期限では発火しない
        t.set(3, Duration::from_secs(60));
        let now = Instant::now();
        assert_eq!(t.pop_due(now), Some(1));
        assert_eq!(t.pop_due(now), None);
        assert!(t.next().unwrap() > now);
    }
}
