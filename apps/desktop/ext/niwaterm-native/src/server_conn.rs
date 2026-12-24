//! サーバー（apps/server、ADR 0011）への接続。読み取りと書き込みはそれぞれ専用のスレッドで行い、
//! JS側へは制御チャネルのメッセージ（JSONの文字列）を渡す。hello・welcomeのやり取りと呼び出しの
//! 組み立ては、サーバーと形を揃えるためJS側（packages/protocol/src/）が持つ。
//!
//! 端末のストリーム（チャネル1以降）は、チャネルを開いた端末の複製（`session.rs`の`TermSession`）へ
//! 読み取りのスレッドから直接渡す。中身が大きく数も多いので、JSを通さない。
//!
//! 書き込みを専用のスレッドへ任せるのは、サーバーが読むのに遅れてソケットの送り口が詰まっても、
//! 呼び出したJSのスレッド（画面の描画と同じ）を止めないため。
//!
//! 別のPCのサーバー（tailnetの待ち受け）へはTCPで繋ぐ。相手が落ちているとTCPの接続は数十秒かかることがあるので、
//! 繋ぐのも書き込みのスレッドで行い、繋がるまでに送ったものは溜めておく。

use std::{
    collections::HashMap,
    io::Read,
    io::Write,
    net::{TcpListener, TcpStream, ToSocketAddrs},
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU32, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};

use niwaterm_protocol::{
    frame::{self, CONTROL_CHANNEL},
    socket::Stream,
    stream::ClientMessage,
    tunnel::{DATA_HEADER, TUNNEL_CHANNEL_BASE, TunnelClientMessage, TunnelServerMessage},
};
use nsh_core::{JsonValue, prelude::*};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

use crate::session::TermSession;

/// 制御チャネルの受け口へ届くもの。Noneは切れた・閉じた
type Incoming = Option<String>;

/// 端末のストリームのチャネルごとの受け口。届いたペイロードをそのまま渡し、切れたら送り口を捨てる
type Routes = Arc<Mutex<HashMap<u32, UnboundedSender<Vec<u8>>>>>;

fn lock(routes: &Routes) -> std::sync::MutexGuard<'_, HashMap<u32, UnboundedSender<Vec<u8>>>> {
    routes.lock().unwrap_or_else(|e| e.into_inner())
}

/// 端末のストリームの1チャネルへの送り口。端末の複製が入力・送り直しの依頼を送る
#[derive(Clone)]
pub struct StreamWriter {
    writer: mpsc::Sender<Vec<u8>>,
    channel: u32,
}

impl StreamWriter {
    /// 切れていたら捨てる。切れたことは制御チャネルの受け口が伝える
    fn post(&self, message: &ClientMessage) {
        let _ = self
            .writer
            .send(frame::encode(self.channel, &message.encode()));
    }

    pub fn input(&self, data: &[u8]) {
        // 大きな貼り付けはフレームの上限に収まるよう分けて送る。サーバーは届いた順にPTYへ書く
        for chunk in data.chunks(frame::MAX_PAYLOAD - 1) {
            self.post(&ClientMessage::Input(chunk.to_vec()));
        }
    }

    pub fn resync(&self) {
        self.post(&ClientMessage::Resync);
    }
}

/// 開いたチャネル。捨てると受け口を外す
pub struct Channel {
    pub writer: StreamWriter,
    routes: Routes,
}

/// 手元で繋がってきた`stream`を、中継のチャネル`channel`でサーバーのPCの`localhost:<port>`へ繋ぐ
fn relay(
    stream: TcpStream,
    channel: u32,
    port: u16,
    routes: &Routes,
    writer: &mpsc::Sender<Vec<u8>>,
) {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_nodelay(true);
    let Ok(mut reader) = stream.try_clone() else {
        return;
    };
    let (tx, mut rx) = unbounded_channel::<Vec<u8>>();
    lock(routes).insert(channel, tx);
    let post = {
        let writer = writer.clone();
        move |message: &TunnelClientMessage| {
            let _ = writer.send(frame::encode(channel, &message.encode()));
        }
    };
    post(&TunnelClientMessage::Open { port });
    let read_post = post.clone();
    let _ = thread::Builder::new()
        .name(format!("niwaterm-tunnel-{channel}-read"))
        .spawn(move || {
            let mut buf = vec![0u8; (64 * 1024).min(frame::MAX_PAYLOAD - DATA_HEADER)];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => read_post(&TunnelClientMessage::Data(buf[..n].to_vec())),
                }
            }
            read_post(&TunnelClientMessage::Close);
        });
    let routes = routes.clone();
    let mut sink = stream;
    let _ = thread::Builder::new()
        .name(format!("niwaterm-tunnel-{channel}-write"))
        .spawn(move || {
            // 接続が切れると受け口が閉じて終わる
            while let Some(payload) = rx.blocking_recv() {
                match TunnelServerMessage::decode(&payload) {
                    Ok(TunnelServerMessage::Data(data)) => {
                        if sink.write_all(&data).is_err() {
                            break;
                        }
                    }
                    Ok(TunnelServerMessage::Close(reason)) => {
                        if !reason.is_empty() {
                            log::warn!("[tunnel] localhost:{port}: {reason}");
                        }
                        break;
                    }
                    Err(e) => log::warn!("[tunnel] {e}"),
                }
            }
            let _ = sink.shutdown(std::net::Shutdown::Both);
            lock(&routes).remove(&channel);
        });
}

#[cfg(test)]
impl Channel {
    /// ソケットを通さないチャネル。送ったフレームは返す受け口へ届く
    pub fn detached(channel: u32) -> (Self, mpsc::Receiver<Vec<u8>>) {
        let (writer, sent) = mpsc::channel();
        (
            Self {
                writer: StreamWriter { writer, channel },
                routes: Routes::default(),
            },
            sent,
        )
    }
}

impl Drop for Channel {
    fn drop(&mut self) {
        lock(&self.routes).remove(&self.writer.channel);
    }
}

/// TCPで繋ぐときに待つ上限。tailnetの向こうのPCが眠っていると応答が無いまま待たされる
const TCP_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);

/// `ServerConnection`の接続先を書いた文字列のうち、TCPを指すものの頭
const TCP_PREFIX: &str = "tcp://";

/// 繋ぐ先
enum Target {
    /// unix domain socketのパス
    Socket(String),
    /// `host:port`
    Tcp(String),
}

impl Target {
    fn parse(text: &str) -> Self {
        match text.strip_prefix(TCP_PREFIX) {
            Some(address) => Self::Tcp(address.to_owned()),
            None => Self::Socket(text.to_owned()),
        }
    }
}

fn connect_tcp(address: &str) -> std::io::Result<Stream> {
    let mut last = None;
    for addr in address.to_socket_addrs()? {
        match TcpStream::connect_timeout(&addr, TCP_CONNECT_TIMEOUT) {
            Ok(stream) => return Ok(stream.into()),
            Err(e) => last = Some(e),
        }
    }
    Err(last.unwrap_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::NotFound,
            format!("no address found for {address}"),
        )
    }))
}

/// 繋いだソケット。TCPでまだ繋いでいる途中ならNone。閉じた後に繋がったものは捨てる
#[derive(Default)]
struct Socket {
    stream: Option<Stream>,
    closed: bool,
}

/// 繋いだソケットと、書き込みのスレッドへの送り口
struct Connection {
    socket: Arc<Mutex<Socket>>,
    /// 繋げなかった・切れた理由
    error: Arc<Mutex<Option<String>>>,
    writer: mpsc::Sender<Vec<u8>>,
    /// 閉じたことを受け口へ伝える。Windowsでは自分の側を`shutdown`しても、相手が閉じるまで
    /// 読み取りのスレッドの`recv`が返らないため、読み取りのスレッドを待たずに伝える
    control: UnboundedSender<Incoming>,
    routes: Routes,
    /// 次に開く中継のチャネルの、[`TUNNEL_CHANNEL_BASE`]からの番号
    next_tunnel: Arc<AtomicU32>,
}

fn lock_socket(socket: &Mutex<Socket>) -> std::sync::MutexGuard<'_, Socket> {
    socket.lock().unwrap_or_else(|e| e.into_inner())
}

impl Connection {
    /// unix domain socketの`path`のサーバーへ繋ぐ。制御チャネルのメッセージは返す受け口へ届き、切れたら受け口が閉じる
    fn open(path: &Path) -> std::io::Result<(Self, UnboundedReceiver<Incoming>)> {
        let stream = Stream::connect(path)?;
        Self::start(Some(stream), None)
    }

    /// `host:port`のサーバーへTCPで繋ぐ。すぐに返り、繋ぐのは書き込みのスレッドが行う。繋げなければ受け口が閉じ、
    /// 理由を`error`に残す
    fn open_tcp(address: String) -> std::io::Result<(Self, UnboundedReceiver<Incoming>)> {
        Self::start(None, Some(address))
    }

    /// 読み書きのスレッドを立てる。`stream`が無ければ`address`へ書き込みのスレッドで繋いでから読み書きを始める
    fn start(
        stream: Option<Stream>,
        address: Option<String>,
    ) -> std::io::Result<(Self, UnboundedReceiver<Incoming>)> {
        let socket = Arc::new(Mutex::new(Socket::default()));
        let error = Arc::new(Mutex::new(None));
        let (control, control_rx) = unbounded_channel();
        let routes = Routes::default();
        let (writer, queue) = mpsc::channel::<Vec<u8>>();
        let spawn_reader = {
            let control = control.clone();
            let routes = routes.clone();
            move |reader: Stream| {
                let control = control.clone();
                let routes = routes.clone();
                thread::Builder::new()
                    .name("niwaterm-server-read".into())
                    .spawn(move || {
                        read_loop(reader, &control, &routes);
                        let _ = control.send(None);
                        lock(&routes).clear();
                    })
                    .map(|_| ())
            }
        };
        let sink = match stream {
            Some(stream) => {
                let reader = stream.try_clone()?;
                let sink = stream.try_clone()?;
                lock_socket(&socket).stream = Some(stream);
                spawn_reader.clone()(reader)?;
                Some(sink)
            }
            None => None,
        };
        let thread_socket = socket.clone();
        let thread_error = error.clone();
        let thread_control = control.clone();
        thread::Builder::new()
            .name("niwaterm-server-write".into())
            .spawn(move || {
                let mut sink = match sink {
                    Some(sink) => sink,
                    None => {
                        let address = address.unwrap_or_default();
                        let fail = |message: String| {
                            log::warn!("[server] {message}");
                            *thread_error.lock().unwrap_or_else(|e| e.into_inner()) = Some(message);
                            let _ = thread_control.send(None);
                        };
                        let stream = match connect_tcp(&address) {
                            Ok(stream) => stream,
                            Err(e) => return fail(format!("failed to connect to {address}: {e}")),
                        };
                        let clones = stream
                            .try_clone()
                            .and_then(|r| Ok((r, stream.try_clone()?)));
                        let (reader, sink) = match clones {
                            Ok(pair) => pair,
                            Err(e) => {
                                return fail(format!(
                                    "failed to use the connection to {address}: {e}"
                                ));
                            }
                        };
                        {
                            let mut guard = lock_socket(&thread_socket);
                            if guard.closed {
                                stream.shutdown();
                                return;
                            }
                            guard.stream = Some(stream);
                        }
                        if let Err(e) = spawn_reader(reader) {
                            return fail(format!("failed to start reading from {address}: {e}"));
                        }
                        sink
                    }
                };
                for bytes in queue {
                    if let Err(e) = sink.write_all(&bytes) {
                        log::warn!("[server] failed to write: {e}");
                        // 読み取りのスレッドも終わらせ、JS側へ切れたことを伝える
                        sink.shutdown();
                        return;
                    }
                }
            })?;
        Ok((
            Self {
                socket,
                error,
                writer,
                control,
                routes,
                next_tunnel: Arc::new(AtomicU32::new(0)),
            },
            control_rx,
        ))
    }

    /// サーバーのPCの`localhost:<remote_port>`への中継を、手元の127.0.0.1の空きポートで待ち受ける。
    /// 繋がってくるたびに中継のチャネルを1つ開く。待ち受けたポートを返す。接続を閉じたら待ち受けもやめる
    fn open_tunnel(&self, remote_port: u16) -> std::io::Result<u16> {
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        let local_port = listener.local_addr()?.port();
        // 接続を閉じたのに気づけるよう、待ちっぱなしにせず時々見に行く
        listener.set_nonblocking(true)?;
        let socket = self.socket.clone();
        let routes = self.routes.clone();
        let writer = self.writer.clone();
        let next = self.next_tunnel.clone();
        thread::Builder::new()
            .name(format!("niwaterm-tunnel-{remote_port}"))
            .spawn(move || {
                loop {
                    if lock_socket(&socket).closed {
                        return;
                    }
                    match listener.accept() {
                        Ok((stream, _)) => {
                            let channel = TUNNEL_CHANNEL_BASE
                                .saturating_add(next.fetch_add(1, Ordering::Relaxed));
                            relay(stream, channel, remote_port, &routes, &writer);
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(std::time::Duration::from_millis(200));
                        }
                        Err(e) => {
                            log::warn!(
                                "[tunnel] stopped listening for localhost:{remote_port}: {e}"
                            );
                            return;
                        }
                    }
                }
            })?;
        Ok(local_port)
    }

    fn send(&self, channel: u32, payload: &[u8]) -> Result<(), String> {
        if payload.len() > frame::MAX_PAYLOAD {
            return Err(format!("payload is too large: {} bytes", payload.len()));
        }
        self.writer
            .send(frame::encode(channel, payload))
            .map_err(|_| "the connection is closed".to_owned())
    }

    /// 端末のストリームのチャネル`channel`を開く。届いたペイロードは返す受け口へ届き、切れたら閉じる
    fn open_channel(&self, channel: u32) -> Result<(Channel, UnboundedReceiver<Vec<u8>>), String> {
        if channel == CONTROL_CHANNEL {
            return Err("channel 0 is the control channel".into());
        }
        let mut routes = lock(&self.routes);
        if routes.get(&channel).is_some_and(|tx| !tx.is_closed()) {
            return Err(format!("channel {channel} is already open"));
        }
        let (tx, rx) = unbounded_channel();
        routes.insert(channel, tx);
        Ok((
            Channel {
                writer: StreamWriter {
                    writer: self.writer.clone(),
                    channel,
                },
                routes: self.routes.clone(),
            },
            rx,
        ))
    }

    fn close(&self) {
        let mut socket = lock_socket(&self.socket);
        socket.closed = true;
        if let Some(stream) = &socket.stream {
            stream.shutdown();
        }
        drop(socket);
        let _ = self.control.send(None);
        // 開いているチャネルの受け口も、読み取りのスレッドを待たずに閉じる
        lock(&self.routes).clear();
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        self.close();
    }
}

fn read_loop(mut reader: Stream, control: &UnboundedSender<Incoming>, routes: &Routes) {
    loop {
        match frame::read(&mut reader) {
            Ok(Some(f)) if f.channel == CONTROL_CHANNEL => match String::from_utf8(f.payload) {
                Ok(text) => {
                    if control.send(Some(text)).is_err() {
                        return;
                    }
                }
                Err(_) => log::warn!("[server] control message is not UTF-8"),
            },
            // 開いていないチャネルのものは、閉じた複製と行き違いに届いたもの
            Ok(Some(f)) => {
                if let Some(tx) = lock(routes).get(&f.channel) {
                    let _ = tx.send(f.payload);
                }
            }
            Ok(None) => return,
            Err(e) => {
                log::warn!("[server] failed to read: {e}");
                return;
            }
        }
    }
}

/// サーバーへの接続。閉じる（または捨てる）とソケットを閉じる。
#[class]
pub struct ServerConnection {
    conn: Connection,
    /// 待っている`next`が持ち出している間はNone
    control: Option<UnboundedReceiver<Incoming>>,
}

#[class]
impl ServerConnection {
    /// `target`のサーバーへ繋ぐ。unix domain socketのパスなら、繋げなければ例外。
    /// `tcp://host:port`ならすぐに返って裏で繋ぎ、繋げなければ`next`がnullで終わって`error`に理由が残る。
    pub fn new(target: String) -> Result<Self, String> {
        let opened = match Target::parse(&target) {
            Target::Socket(path) => Connection::open(Path::new(&path))
                .map_err(|e| format!("failed to connect to {path}: {e}")),
            Target::Tcp(address) => Connection::open_tcp(address.clone())
                .map_err(|e| format!("failed to connect to {address}: {e}")),
        };
        let (conn, control) = opened?;
        Ok(Self {
            conn,
            control: Some(control),
        })
    }

    /// 制御チャネルで次に届いたメッセージ（JSONの文字列）。切れたらnull。
    pub async fn next(this: Instance<Self>) -> JsonValue {
        let Some(mut rx) = this.with_mut(|s| s.control.take()) else {
            return JsonValue::Null;
        };
        let message = rx.recv().await.flatten();
        // 切れた後の`next`もnullを返し続けるよう、受け口は戻さない
        if message.is_some() && !this.is_disposed() {
            this.with_mut(|s| s.control = Some(rx));
        }
        message.map_or(JsonValue::Null, JsonValue::String)
    }

    /// 制御チャネルへメッセージ（JSONの文字列）を送る。切れていたら例外。
    pub fn send(&mut self, text: String) -> Result<(), String> {
        self.conn.send(CONTROL_CHANNEL, text.as_bytes())
    }

    /// 端末のストリームのチャネル`channel`（1以上）を開き、そこへ流れるサーバーの端末の複製を作る。
    /// 最初のスナップショットが届くまでは`{ cols, rows, maxScrollback? }`の空の画面。
    /// サーバーへ`terminal.attach`で同じチャネルを結び付けるのは呼び出し側で、結び付ける前に開く。
    /// 複製を閉じるとチャネルも閉じる。チャネルが使用中なら例外。
    pub fn open_replica(
        &mut self,
        channel: f64,
        options: JsonValue,
    ) -> Result<TermSession, String> {
        let channel = u32::try_from(channel as i64)
            .ok()
            .filter(|c| f64::from(*c) == channel)
            .ok_or_else(|| format!("channel must be an integer from 1 to {}", u32::MAX))?;
        let (channel, incoming) = self.conn.open_channel(channel)?;
        TermSession::replica(channel, incoming, &options)
    }

    /// サーバーのPCの`localhost:<port>`への中継を手元の127.0.0.1で待ち受け、待ち受けたポートを返す。
    /// 接続先のホストのブラウザタブで、ホストPCの開発サーバーを開くのに使う。接続を閉じるまで待ち受ける。
    pub fn open_tunnel(&self, port: f64) -> Result<f64, String> {
        let port = u16::try_from(port as i64)
            .ok()
            .filter(|p| f64::from(*p) == port && *p != 0)
            .ok_or_else(|| "port must be an integer from 1 to 65535".to_owned())?;
        self.conn
            .open_tunnel(port)
            .map(f64::from)
            .map_err(|e| format!("cannot open a tunnel to localhost:{port}: {e}"))
    }

    /// 繋げなかった理由。繋げている・まだ繋いでいる途中ならnull。
    pub fn error(&self) -> Option<String> {
        self.conn
            .error
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// 接続を閉じる。待っている`next`はnullで終わる。
    pub fn close(&mut self) {
        self.conn.close();
    }
}

#[cfg(test)]
mod tests {
    use std::{
        path::PathBuf,
        sync::atomic::{AtomicU32, Ordering},
    };

    use niwaterm_protocol::socket::Listener;

    use super::*;

    fn socket_path() -> PathBuf {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        // AF_UNIXのパスは108バイトまでなので、深い一時ディレクトリを避けて短く付ける
        std::env::temp_dir().join(format!(
            "nwconn-{}-{}.sock",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ))
    }

    /// 繋いだ接続と、サーバー側の端
    fn connected() -> (Connection, UnboundedReceiver<Incoming>, Stream, PathBuf) {
        let path = socket_path();
        let listener = Listener::bind(&path).unwrap();
        let accepted = thread::spawn(move || listener.accept().unwrap());
        let (conn, control) = Connection::open(&path).unwrap();
        (conn, control, accepted.join().unwrap(), path)
    }

    #[test]
    fn passes_control_messages_both_ways_and_skips_streams() {
        let (conn, mut control, mut server, path) = connected();
        conn.send(CONTROL_CHANNEL, br#"{"type":"hello"}"#).unwrap();
        let sent = frame::read(&mut server).unwrap().unwrap();
        assert_eq!(sent.channel, CONTROL_CHANNEL);
        assert_eq!(sent.payload, br#"{"type":"hello"}"#);

        server.write_all(&frame::encode(3, b"\x03output")).unwrap();
        server
            .write_all(&frame::encode(CONTROL_CHANNEL, br#"{"type":"welcome"}"#))
            .unwrap();
        assert_eq!(
            control.blocking_recv().flatten().as_deref(),
            Some(r#"{"type":"welcome"}"#)
        );
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn closing_either_side_ends_the_control_messages() {
        let (conn, mut control, server, path) = connected();
        drop(server);
        assert_eq!(control.blocking_recv(), Some(None));
        let _ = std::fs::remove_file(path);

        let (conn2, mut control2, _server2, path2) = connected();
        conn2.close();
        assert_eq!(control2.blocking_recv(), Some(None));
        drop(conn);
        let _ = std::fs::remove_file(path2);
    }

    #[test]
    fn rejects_oversized_payloads() {
        let (conn, _control, _server, path) = connected();
        let big = vec![0u8; frame::MAX_PAYLOAD + 1];
        assert!(conn.send(CONTROL_CHANNEL, &big).is_err());
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn routes_stream_frames_to_open_channels_and_sends_input() {
        let (conn, _control, mut server, path) = connected();
        let (channel, mut incoming) = conn.open_channel(3).unwrap();
        assert!(conn.open_channel(3).is_err());
        assert!(conn.open_channel(CONTROL_CHANNEL).is_err());

        // 開いていないチャネルのものは捨て、開いたチャネルのものだけが届く
        server.write_all(&frame::encode(4, b"\x03other")).unwrap();
        server.write_all(&frame::encode(3, b"\x03mine")).unwrap();
        assert_eq!(incoming.blocking_recv().unwrap(), b"\x03mine");

        channel.writer.input(b"ls\r");
        channel.writer.resync();
        let input = frame::read(&mut server).unwrap().unwrap();
        assert_eq!((input.channel, input.payload), (3, b"\x01ls\r".to_vec()));
        let resync = frame::read(&mut server).unwrap().unwrap();
        assert_eq!((resync.channel, resync.payload), (3, vec![2]));

        // 閉じたチャネルは開き直せる
        drop(channel);
        drop(incoming);
        let (_again, _rx) = conn.open_channel(3).unwrap();
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn closing_the_connection_ends_open_channels() {
        let (conn, _control, _server, path) = connected();
        let (_channel, mut incoming) = conn.open_channel(1).unwrap();
        conn.close();
        assert_eq!(incoming.blocking_recv(), None);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn connects_over_tcp_and_sends_what_was_queued_while_connecting() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap().to_string();
        // 繋がる前に送ったものも、繋がってから届く
        let (conn, mut control) = Connection::open_tcp(address).unwrap();
        conn.send(CONTROL_CHANNEL, br#"{"type":"hello"}"#).unwrap();
        let mut server: Stream = listener.accept().unwrap().0.into();
        let sent = frame::read(&mut server).unwrap().unwrap();
        assert_eq!(sent.payload, br#"{"type":"hello"}"#);
        server
            .write_all(&frame::encode(CONTROL_CHANNEL, br#"{"type":"welcome"}"#))
            .unwrap();
        assert_eq!(
            control.blocking_recv().flatten().as_deref(),
            Some(r#"{"type":"welcome"}"#)
        );
        assert!(conn.error.lock().unwrap().is_none());
    }

    #[test]
    fn a_failed_tcp_connection_ends_the_control_messages_with_the_reason() {
        // 空いたポートを掴んで放し、誰も待ち受けていない番号にする
        let address = {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            listener.local_addr().unwrap().to_string()
        };
        let (conn, mut control) = Connection::open_tcp(address.clone()).unwrap();
        assert_eq!(control.blocking_recv(), Some(None));
        let error = conn.error.lock().unwrap().clone().unwrap();
        assert!(error.contains(&address), "{error}");
    }

    #[test]
    fn relays_a_local_connection_through_a_tunnel_channel() {
        use std::io::Read as _;
        let (conn, _control, mut server, path) = connected();
        let local = conn.open_tunnel(5173).unwrap();
        let mut browser = std::net::TcpStream::connect(("127.0.0.1", local)).unwrap();
        browser.write_all(b"GET /").unwrap();

        let open = frame::read(&mut server).unwrap().unwrap();
        assert!(open.channel >= TUNNEL_CHANNEL_BASE);
        assert_eq!(
            TunnelClientMessage::decode(&open.payload).unwrap(),
            TunnelClientMessage::Open { port: 5173 }
        );
        let mut sent = Vec::new();
        while sent.len() < 5 {
            let data = frame::read(&mut server).unwrap().unwrap();
            assert_eq!(data.channel, open.channel);
            let TunnelClientMessage::Data(bytes) =
                TunnelClientMessage::decode(&data.payload).unwrap()
            else {
                panic!("expected data");
            };
            sent.extend(bytes);
        }
        assert_eq!(sent, b"GET /");

        // サーバーが返したものは手元へ届き、閉じると手元も閉じる
        let reply = TunnelServerMessage::Data(b"200 OK".to_vec()).encode();
        server
            .write_all(&frame::encode(open.channel, &reply))
            .unwrap();
        let close = TunnelServerMessage::Close(String::new()).encode();
        server
            .write_all(&frame::encode(open.channel, &close))
            .unwrap();
        let mut got = Vec::new();
        browser.read_to_end(&mut got).unwrap();
        assert_eq!(got, b"200 OK");
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn parses_tcp_targets() {
        assert!(matches!(Target::parse("tcp://my-pc:47321"), Target::Tcp(a) if a == "my-pc:47321"));
        assert!(matches!(
            Target::parse("/tmp/server.sock"),
            Target::Socket(_)
        ));
    }

    #[test]
    fn splits_large_input_into_frames() {
        let (conn, _control, mut server, path) = connected();
        let (channel, _incoming) = conn.open_channel(2).unwrap();
        let big = vec![b'a'; frame::MAX_PAYLOAD + 10];
        channel.writer.input(&big);
        let first = frame::read(&mut server).unwrap().unwrap();
        let second = frame::read(&mut server).unwrap().unwrap();
        assert_eq!(first.payload.len(), frame::MAX_PAYLOAD);
        assert_eq!(first.payload.len() + second.payload.len() - 2, big.len());
        let _ = std::fs::remove_file(path);
    }
}
