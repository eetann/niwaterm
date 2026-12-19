//! サーバー（apps/server、ADR 0011）への接続。読み取りと書き込みはそれぞれ専用のスレッドで行い、
//! JS側へは制御チャネルのメッセージ（JSONの文字列）を渡す。hello・welcomeのやり取りと呼び出しの
//! 組み立ては、サーバーと形を揃えるためJS側（packages/protocol/src/）が持つ。
//!
//! 書き込みを専用のスレッドへ任せるのは、サーバーが読むのに遅れてソケットの送り口が詰まっても、
//! 呼び出したJSのスレッド（画面の描画と同じ）を止めないため。

use std::{io::Write, path::Path, sync::mpsc, thread};

use niwaterm_protocol::{
    frame::{self, CONTROL_CHANNEL},
    socket::Stream,
};
use nsh_core::{JsonValue, prelude::*};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

/// 制御チャネルの受け口へ届くもの。Noneは切れた・閉じた
type Incoming = Option<String>;

/// 繋いだソケットと、書き込みのスレッドへの送り口
struct Connection {
    stream: Stream,
    writer: mpsc::Sender<Vec<u8>>,
    /// 閉じたことを受け口へ伝える。Windowsでは自分の側を`shutdown`しても、相手が閉じるまで
    /// 読み取りのスレッドの`recv`が返らないため、読み取りのスレッドを待たずに伝える
    control: UnboundedSender<Incoming>,
}

impl Connection {
    /// `path`のサーバーへ繋ぐ。制御チャネルのメッセージは返す受け口へ届き、切れたら受け口が閉じる
    fn open(path: &Path) -> std::io::Result<(Self, UnboundedReceiver<Incoming>)> {
        let stream = Stream::connect(path)?;
        let reader = stream.try_clone()?;
        let mut sink = stream.try_clone()?;
        let (control, control_rx) = unbounded_channel();
        let control_tx = control.clone();
        thread::Builder::new()
            .name("niwaterm-server-read".into())
            .spawn(move || {
                read_loop(reader, &control_tx);
                let _ = control_tx.send(None);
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

    fn close(&self) {
        self.stream.shutdown();
        let _ = self.control.send(None);
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        self.close();
    }
}

fn read_loop(mut reader: Stream, control: &UnboundedSender<Incoming>) {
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
            // 端末のストリームは、attachした端末が無ければ受け取る先が無い
            Ok(Some(_)) => {}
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
}
