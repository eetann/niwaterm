//! 接続先のホストの`localhost:<port>`への中継（niwaterm_protocol::tunnel）。中継のチャネルに「開く」が届いたら、
//! ホストの`localhost:<port>`へTCPで繋ぎ、両方向へバイト列を流す。繋ぐのと書くのは中継ごとのスレッドで行い、
//! メインループを止めない

use std::{
    collections::HashMap,
    io::{Read, Write},
    net::{Shutdown, SocketAddr, TcpStream},
    sync::mpsc,
    thread,
    time::Duration,
};

use niwaterm_protocol::{
    frame,
    tunnel::{DATA_HEADER, TunnelClientMessage, TunnelServerMessage},
};

use crate::conn::ConnWriter;

/// ホストの開発サーバーへ繋ぐのに待つ上限。同じPCなので、応答が無ければ待っても無駄
const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);

/// 一度に読む大きさ。フレームの上限には十分届かない
const READ_CHUNK: usize = 64 * 1024;

/// 開いている中継（接続とチャネルごと）。捨てると書き込みのスレッドが終わり、ソケットを閉じる
#[derive(Default)]
pub struct Tunnels {
    open: HashMap<(u64, u32), mpsc::Sender<Option<Vec<u8>>>>,
}

impl Tunnels {
    /// 中継のチャネル`channel`に届いたもの
    pub fn message(&mut self, conn: u64, channel: u32, payload: &[u8], writer: &ConnWriter) {
        let message = match TunnelClientMessage::decode(payload) {
            Ok(m) => m,
            Err(e) => {
                eprintln!("[niwaterm-server] connection {conn}: tunnel {channel}: {e}");
                return;
            }
        };
        match message {
            TunnelClientMessage::Open { port } => {
                let (tx, rx) = mpsc::channel();
                self.open.insert((conn, channel), tx);
                spawn(port, channel, rx, writer.clone());
            }
            TunnelClientMessage::Data(data) => {
                if let Some(tx) = self.open.get(&(conn, channel)) {
                    let _ = tx.send(Some(data));
                }
            }
            TunnelClientMessage::Close => {
                if let Some(tx) = self.open.remove(&(conn, channel)) {
                    let _ = tx.send(None);
                }
            }
        }
    }

    /// 接続が切れた。その接続の中継をすべて閉じる
    pub fn close_conn(&mut self, conn: u64) {
        self.open.retain(|(c, _), _| *c != conn);
    }
}

/// ホストの`localhost`。開発サーバーはIPv4・IPv6のどちらかだけで待ち受けていることがあるので両方試す
fn connect(port: u16) -> std::io::Result<TcpStream> {
    let mut last = None;
    for ip in ["127.0.0.1", "::1"] {
        let addr = SocketAddr::new(ip.parse().expect("loopback address"), port);
        match TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT) {
            Ok(s) => return Ok(s),
            Err(e) => last = Some(e),
        }
    }
    Err(last.expect("tried at least one address"))
}

fn send(writer: &ConnWriter, channel: u32, message: &TunnelServerMessage) {
    writer.send(channel, &message.encode());
}

/// 繋いでから、届いた分を書く。読むのは別のスレッド
fn spawn(port: u16, channel: u32, rx: mpsc::Receiver<Option<Vec<u8>>>, writer: ConnWriter) {
    let spawned = thread::Builder::new()
        .name(format!("tunnel-{port}"))
        .spawn(move || {
            let mut socket = match connect(port) {
                Ok(s) => s,
                Err(e) => {
                    send(
                        &writer,
                        channel,
                        &TunnelServerMessage::Close(format!("localhost:{port}: {e}")),
                    );
                    return;
                }
            };
            let _ = socket.set_nodelay(true);
            let Ok(mut reader) = socket.try_clone() else {
                send(
                    &writer,
                    channel,
                    &TunnelServerMessage::Close("cannot clone the socket".into()),
                );
                return;
            };
            let read_writer = writer.clone();
            let _ = thread::Builder::new()
                .name(format!("tunnel-{port}-read"))
                .spawn(move || {
                    let mut buf = vec![0u8; READ_CHUNK.min(frame::MAX_PAYLOAD - DATA_HEADER)];
                    loop {
                        match reader.read(&mut buf) {
                            Ok(0) => break,
                            Ok(n) => send(
                                &read_writer,
                                channel,
                                &TunnelServerMessage::Data(buf[..n].to_vec()),
                            ),
                            Err(_) => break,
                        }
                    }
                    send(
                        &read_writer,
                        channel,
                        &TunnelServerMessage::Close(String::new()),
                    );
                });
            // 閉じるよう頼まれた（None）か、中継を捨てた（送り口が無くなった）ら閉じる
            while let Ok(Some(data)) = rx.recv() {
                if socket.write_all(&data).is_err() {
                    break;
                }
            }
            let _ = socket.shutdown(Shutdown::Both);
        });
    if let Err(e) = spawned {
        eprintln!("[niwaterm-server] cannot start a tunnel to localhost:{port}: {e}");
    }
}
