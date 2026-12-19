//! サーバーのイベントループ。
//!
//! 接続ごとに読み取りと書き込みのスレッドを持ち、読んだフレームは[`Event`]としてメインスレッドへ送る。
//! QuickJSはスレッドをまたげないので、JSを呼ぶのはメインスレッドだけにする。

use std::{
    cmp::Reverse,
    collections::{BinaryHeap, HashMap},
    io::Write,
    path::PathBuf,
    sync::mpsc::{self, Receiver, RecvTimeoutError, Sender},
    thread,
    time::{Duration, Instant},
};

use crate::{
    frame::{self, CONTROL_CHANNEL},
    handshake::{self, Answer, ServerInfo},
    js::{Command, JsHost},
    socket::{Listener, Stream},
};

pub struct Options {
    pub socket: PathBuf,
    pub info: ServerInfo,
    /// サーバーのJS（バンドル済み）
    pub script: String,
}

enum Event {
    Connected { conn: u64, writer: Sender<Outgoing> },
    Frame { conn: u64, frame: frame::Frame },
    Disconnected { conn: u64 },
}

/// 書き込みのスレッドへの頼みごと
enum Outgoing {
    Bytes(Vec<u8>),
    /// ここまでを書いたら切る
    Close,
}

struct Connection {
    writer: Sender<Outgoing>,
    /// helloを受けてwelcomeを返したか
    ready: bool,
}

/// 待ち受けを始め、`ready`を呼んでからイベントループを回す。待ち受けに失敗したら返る
pub fn run(options: Options, ready: impl FnOnce()) -> Result<(), String> {
    let host = JsHost::new(&options.script)?;
    let listener = Listener::bind(&options.socket)
        .map_err(|e| format!("cannot listen on {}: {e}", options.socket.display()))?;
    let _socket_file = SocketFile(options.socket.clone());
    let (events, rx) = mpsc::channel();
    thread::Builder::new()
        .name("accept".into())
        .spawn(move || accept_loop(&listener, &events))
        .map_err(|e| e.to_string())?;
    ready();
    Loop {
        host,
        info: options.info,
        connections: HashMap::new(),
        timers: Timers::default(),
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
    let mut writer_stream = stream.try_clone()?;
    let (writer, outgoing) = mpsc::channel::<Outgoing>();
    // 書き込みは専用のスレッドで行う。遅いクライアントにメインスレッドを止めさせないため
    thread::Builder::new()
        .name(format!("conn-{conn}-write"))
        .spawn(move || {
            for out in outgoing {
                match out {
                    Outgoing::Bytes(bytes) => {
                        if writer_stream.write_all(&bytes).is_err() {
                            break;
                        }
                    }
                    Outgoing::Close => break,
                }
            }
            // 読み取りのスレッドも終わらせ、Disconnectedを届けさせる
            writer_stream.shutdown();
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
    connections: HashMap<u64, Connection>,
    timers: Timers,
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
                if let Some(c) = self.connections.remove(&conn)
                    && c.ready
                {
                    self.host.disconnected(conn);
                    self.apply_commands();
                }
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
                    send_control(&c.writer, &message.to_string());
                    eprintln!("[niwaterm-server] connection {conn}: {client} attached");
                    self.host.connected(conn, &client);
                    self.apply_commands();
                }
                Answer::Reject(message) => {
                    eprintln!("[niwaterm-server] connection {conn}: rejected: {message}");
                    send_control(&c.writer, &message.to_string());
                    let _ = c.writer.send(Outgoing::Close);
                }
            }
            return;
        }
        if frame.channel != CONTROL_CHANNEL {
            // 端末のストリームはまだ無い
            eprintln!(
                "[niwaterm-server] connection {conn}: frame on unknown channel {}",
                frame.channel
            );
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

    fn apply_commands(&mut self) {
        for command in self.host.drain() {
            match command {
                Command::Send { conn, text } => {
                    if let Some(c) = self.connections.get(&conn) {
                        send_control(&c.writer, &text);
                    }
                }
                Command::Close { conn } => {
                    if let Some(c) = self.connections.get(&conn) {
                        let _ = c.writer.send(Outgoing::Close);
                    }
                }
                Command::SetTimer { id, ms } => self.timers.set(id, Duration::from_millis(ms)),
                Command::ClearTimer { id } => self.timers.clear(id),
            }
        }
    }
}

fn send_control(writer: &Sender<Outgoing>, text: &str) {
    if text.len() > frame::MAX_PAYLOAD {
        eprintln!(
            "[niwaterm-server] dropped a control message of {} bytes",
            text.len()
        );
        return;
    }
    let _ = writer.send(Outgoing::Bytes(frame::encode(
        CONTROL_CHANNEL,
        text.as_bytes(),
    )));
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
