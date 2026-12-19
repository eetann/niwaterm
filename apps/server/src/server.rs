//! サーバーのイベントループ。
//!
//! 接続ごとに読み取りと書き込みのスレッドを持ち、読んだフレームは[`Event`]としてメインスレッドへ送る。
//! QuickJSはスレッドをまたげないので、JSを呼ぶのはメインスレッドだけにする。端末は端末ごとの
//! スレッド（[`Terminal`]）が持ち、クライアントの入力はメインスレッドがそこへ振り分ける。

use std::{
    cmp::Reverse,
    collections::{BinaryHeap, HashMap},
    path::PathBuf,
    sync::mpsc::{self, Receiver, RecvTimeoutError, Sender},
    thread,
    time::{Duration, Instant},
};

use niwaterm_term::SpawnOptions;
use serde_json::Value;

use crate::{
    conn::ConnWriter,
    frame::{self, CONTROL_CHANNEL},
    handshake::{self, Answer, ServerInfo},
    js::{Command, JsHost, TerminalOp},
    process,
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
    pub info: ServerInfo,
    /// サーバーのJS（バンドル済み）
    pub script: String,
}

enum Event {
    Connected {
        conn: u64,
        writer: ConnWriter,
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
}

struct Connection {
    writer: ConnWriter,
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
        "appVariant": options.app_variant,
        "pid": std::process::id(),
    });
    let terminals = Terminals::default();
    let host = JsHost::new(&options.script, &js_options, &terminals)?;
    let listener = Listener::bind(&options.socket)
        .map_err(|e| format!("cannot listen on {}: {e}", options.socket.display()))?;
    let _socket_file = SocketFile(options.socket.clone());
    let (events, rx) = mpsc::channel();
    let accept_events = events.clone();
    thread::Builder::new()
        .name("accept".into())
        .spawn(move || accept_loop(&listener, &accept_events))
        .map_err(|e| e.to_string())?;
    ready();
    Loop {
        host,
        info: options.info,
        events,
        connections: HashMap::new(),
        terminals,
        channels: HashMap::new(),
        timers: Timers::default(),
        exiting: false,
    }
    .run(&rx);
    Ok(())
}

/// 終わるときにソケットのファイルを消す（異常終了で残ったものは次の[`Listener::bind`]が片付ける）
struct SocketFile(PathBuf);

impl Drop for SocketFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn accept_loop(listener: &Listener, events: &Sender<Event>) {
    let mut next = 0u64;
    loop {
        let stream = match listener.accept() {
            Ok(s) => s,
            Err(e) => {
                eprintln!("[niwaterm-server] accept failed: {e}");
                continue;
            }
        };
        next += 1;
        if let Err(e) = spawn_connection(next, stream, events.clone()) {
            eprintln!("[niwaterm-server] cannot start connection {next}: {e}");
        }
    }
}

fn spawn_connection(conn: u64, stream: Stream, events: Sender<Event>) -> std::io::Result<()> {
    let drained = events.clone();
    let writer = ConnWriter::spawn(conn, stream.try_clone()?, move || {
        let _ = drained.send(Event::Drained { conn });
    })?;
    if events.send(Event::Connected { conn, writer }).is_err() {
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
                        break;
                    }
                }
            }
            reader.shutdown();
            let _ = events.send(Event::Disconnected { conn });
        })?;
    Ok(())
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
    info: ServerInfo,
    /// 端末のスレッドがメインループへ知らせるための口
    events: Sender<Event>,
    connections: HashMap<u64, Connection>,
    terminals: Terminals,
    /// 接続とチャネル番号から、そのチャネルに流している端末
    channels: HashMap<(u64, u32), String>,
    timers: Timers,
    /// JSが終わりを頼んだ。今の出来事を処理し終えたらループを抜ける
    exiting: bool,
}

impl Loop {
    fn run(mut self, rx: &Receiver<Event>) {
        loop {
            let event = match self.timers.next() {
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
            if self.exiting {
                self.close_all();
                return;
            }
        }
    }

    fn handle(&mut self, event: Event) {
        match event {
            Event::Connected { conn, writer } => {
                self.connections.insert(
                    conn,
                    Connection {
                        writer,
                        ready: false,
                    },
                );
            }
            Event::Frame { conn, frame } => self.frame(conn, frame),
            Event::Disconnected { conn } => {
                self.channels.retain(|(c, _), _| *c != conn);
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
                if matches!(notice, Notice::Exit(_)) {
                    self.terminals.borrow_mut().remove(&id);
                    self.channels.retain(|_, t| *t != id);
                }
                self.host.terminal(&id, &notice.to_json().to_string());
                self.apply_commands();
            }
            Event::Process { id, result } => {
                self.host.process(id, &result);
                self.apply_commands();
            }
        }
    }

    fn frame(&mut self, conn: u64, frame: frame::Frame) {
        let Some(c) = self.connections.get_mut(&conn) else {
            return;
        };
        if !c.ready {
            let answer = if frame.channel == CONTROL_CHANNEL {
                handshake::answer(&frame.payload, &self.info)
            } else {
                handshake::answer(b"", &self.info)
            };
            match answer {
                Answer::Welcome { message, client } => {
                    c.ready = true;
                    c.writer
                        .send(CONTROL_CHANNEL, message.to_string().as_bytes());
                    eprintln!("[niwaterm-server] connection {conn}: {client} attached");
                    self.host.connected(conn, &client);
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
        let terminals = self.terminals.borrow();
        let Some(terminal) = self
            .channels
            .get(&(conn, frame.channel))
            .and_then(|id| terminals.get(id))
        else {
            // detachやシェルの終了と行き違いに届いたもの
            return;
        };
        match ClientMessage::decode(&frame.payload) {
            Ok(ClientMessage::Input(data)) => terminal.input(data),
            Ok(ClientMessage::Resync) => terminal.resync(conn, frame.channel),
            Err(e) => eprintln!(
                "[niwaterm-server] connection {conn}: channel {}: {e}",
                frame.channel
            ),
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
                Command::KillTerminal { id } => {
                    if let Some(t) = self.terminals.borrow().get(&id) {
                        t.kill();
                    }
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
                    process::spawn(&options, move |result| {
                        let _ = events.send(Event::Process { id, result });
                    });
                }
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
            spawn_options(options).and_then(|options| {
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
