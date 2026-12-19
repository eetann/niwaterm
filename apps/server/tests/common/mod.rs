//! 結合テストで使う、実行ファイルを起動してunix socketで繋ぐクライアント

#![allow(dead_code)]

use std::{
    io::Write,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU32, Ordering},
        mpsc::{self, Receiver},
    },
    thread,
    time::{Duration, Instant},
};

use niwaterm_server::{
    frame::{self, CONTROL_CHANNEL, Frame},
    socket::Stream,
};
use serde_json::{Value, json};

/// 応答を待つ上限。サーバーが固まってもテストが止まり続けないようにする
pub const TIMEOUT: Duration = Duration::from_secs(20);

pub fn socket_path() -> PathBuf {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    // AF_UNIXのパスは108バイトまでなので、深い一時ディレクトリを避けて短く付ける
    std::env::temp_dir().join(format!(
        "nwsrv-{}-{}.sock",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ))
}

pub struct Server {
    pub child: Child,
    pub socket: PathBuf,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_file(&self.socket);
    }
}

pub fn spawn(socket: &Path) -> Child {
    spawn_with(socket, &[])
}

/// `--socket`に`args`を足して起動する
pub fn spawn_with(socket: &Path, args: &[&std::ffi::OsStr]) -> Child {
    Command::new(env!("CARGO_BIN_EXE_niwaterm-server"))
        .arg("--socket")
        .arg(socket)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap()
}

pub fn start() -> Server {
    start_with(&[])
}

pub fn start_with(args: &[&std::ffi::OsStr]) -> Server {
    let socket = socket_path();
    let child = spawn_with(&socket, args);
    let server = Server { child, socket };
    let deadline = Instant::now() + Duration::from_secs(10);
    while Stream::connect(&server.socket).is_err() {
        assert!(Instant::now() < deadline, "server did not start listening");
        thread::sleep(Duration::from_millis(20));
    }
    server
}

pub fn hello(vt: Value) -> Value {
    json!({ "type": "hello", "protocol": 1, "vt": vt, "client": "test" })
}

/// 読み取りを別スレッドで行い、待つときに上限を付けられるようにした接続
pub struct Client {
    stream: Stream,
    frames: Receiver<Frame>,
    next_id: u64,
    paused: Arc<AtomicBool>,
}

impl Client {
    pub fn connect(socket: &Path) -> Self {
        let stream = Stream::connect(socket).unwrap();
        let mut reader = stream.try_clone().unwrap();
        let (tx, frames) = mpsc::channel();
        let paused = Arc::new(AtomicBool::new(false));
        let gate = paused.clone();
        thread::spawn(move || {
            loop {
                while gate.load(Ordering::Acquire) {
                    thread::sleep(Duration::from_millis(10));
                }
                let Ok(Some(frame)) = frame::read(&mut reader) else {
                    return;
                };
                if tx.send(frame).is_err() {
                    return;
                }
            }
        });
        Self {
            stream,
            frames,
            next_id: 0,
            paused,
        }
    }

    /// helloを送ってwelcomeを受ける
    pub fn attach(socket: &Path) -> Self {
        let mut client = Self::connect(socket);
        client.send(&hello(Value::Null));
        assert_eq!(client.receive().unwrap()["type"], "welcome");
        client
    }

    /// ソケットから読むのを止める・再開する（読み取りの途中のフレームは読み切る）
    pub fn set_paused(&self, paused: bool) {
        self.paused.store(paused, Ordering::Release);
    }

    pub fn send_frame(&mut self, channel: u32, payload: &[u8]) {
        self.stream
            .write_all(&frame::encode(channel, payload))
            .unwrap();
    }

    pub fn send(&mut self, message: &Value) {
        self.send_frame(CONTROL_CHANNEL, message.to_string().as_bytes());
    }

    /// 次のフレーム。切れたら`None`
    pub fn frame(&mut self) -> Option<Frame> {
        match self.frames.recv_timeout(TIMEOUT) {
            Ok(frame) => Some(frame),
            Err(mpsc::RecvTimeoutError::Disconnected) => None,
            Err(mpsc::RecvTimeoutError::Timeout) => panic!("no frame within {TIMEOUT:?}"),
        }
    }

    /// 次のフレーム。切れたら`Some(None)`、[`TIMEOUT`]までに来なければ`None`
    pub fn poll(&mut self) -> Option<Option<Frame>> {
        match self.frames.recv_timeout(TIMEOUT) {
            Ok(frame) => Some(Some(frame)),
            Err(mpsc::RecvTimeoutError::Disconnected) => Some(None),
            Err(mpsc::RecvTimeoutError::Timeout) => None,
        }
    }

    /// 次の制御メッセージ。切れたら`None`
    pub fn receive(&mut self) -> Option<Value> {
        let frame = self.frame()?;
        assert_eq!(frame.channel, CONTROL_CHANNEL);
        Some(serde_json::from_slice(&frame.payload).unwrap())
    }

    /// 呼び出して答えを待つ。途中に届いた端末のストリームのフレームは`streams`へ溜める
    pub fn call(&mut self, method: &str, params: Value, streams: &mut Vec<Frame>) -> Value {
        self.next_id += 1;
        let id = self.next_id;
        self.send(&json!({ "type": "call", "id": id, "method": method, "params": params }));
        loop {
            let frame = self
                .frame()
                .expect("connection closed while waiting for an answer");
            if frame.channel != CONTROL_CHANNEL {
                streams.push(frame);
                continue;
            }
            let message: Value = serde_json::from_slice(&frame.payload).unwrap();
            if message["id"] == id {
                return message;
            }
        }
    }
}
