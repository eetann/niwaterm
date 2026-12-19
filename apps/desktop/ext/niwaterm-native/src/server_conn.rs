//! サーバー（apps/server、ADR 0011）への接続。読み取りと書き込みはそれぞれ専用のスレッドで行い、
//! JS側へは制御チャネルのメッセージ（JSONの文字列）を渡す。hello・welcomeのやり取りと呼び出しの
//! 組み立ては、サーバーと形を揃えるためJS側（packages/protocol/src/）が持つ。
//!
//! 端末のストリーム（チャネル1以降）は、チャネルを開いた端末の複製（`session.rs`の`TermSession`）へ
//! 読み取りのスレッドから直接渡す。中身が大きく数も多いので、JSを通さない。
//!
//! 書き込みを専用のスレッドへ任せるのは、サーバーが読むのに遅れてソケットの送り口が詰まっても、
//! 呼び出したJSのスレッド（画面の描画と同じ）を止めないため。

use std::{
    collections::HashMap,
    io::Write,
    path::Path,
    sync::{Arc, Mutex, mpsc},
    thread,
};

use niwaterm_protocol::{
    frame::{self, CONTROL_CHANNEL},
    socket::Stream,
    stream::ClientMessage,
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

/// 繋いだソケットと、書き込みのスレッドへの送り口
struct Connection {
    stream: Stream,
    writer: mpsc::Sender<Vec<u8>>,
    /// 閉じたことを受け口へ伝える。Windowsでは自分の側を`shutdown`しても、相手が閉じるまで
    /// 読み取りのスレッドの`recv`が返らないため、読み取りのスレッドを待たずに伝える
    control: UnboundedSender<Incoming>,
    routes: Routes,
}

impl Connection {
    /// `path`のサーバーへ繋ぐ。制御チャネルのメッセージは返す受け口へ届き、切れたら受け口が閉じる
    fn open(path: &Path) -> std::io::Result<(Self, UnboundedReceiver<Incoming>)> {
        let stream = Stream::connect(path)?;
        let reader = stream.try_clone()?;
        let mut sink = stream.try_clone()?;
        let (control, control_rx) = unbounded_channel();
        let control_tx = control.clone();
        let routes = Routes::default();
        let reader_routes = routes.clone();
        thread::Builder::new()
            .name("niwaterm-server-read".into())
            .spawn(move || {
                read_loop(reader, &control_tx, &reader_routes);
                let _ = control_tx.send(None);
                lock(&reader_routes).clear();
            })?;
        let (writer, queue) = mpsc::channel::<Vec<u8>>();
        thread::Builder::new()
            .name("niwaterm-server-write".into())
            .spawn(move || {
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
                stream,
                writer,
                control,
                routes,
            },
            control_rx,
        ))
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
        self.stream.shutdown();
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
    /// `socketPath`で待ち受けるサーバーへ繋ぐ。繋げなければ例外。
    pub fn new(socket_path: String) -> Result<Self, String> {
        let (conn, control) = Connection::open(Path::new(&socket_path))
            .map_err(|e| format!("failed to connect to {socket_path}: {e}"))?;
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
