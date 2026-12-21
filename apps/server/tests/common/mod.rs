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
    stream::{Replicator, Update},
};
use niwaterm_term::vt::{CellSize, Terminal};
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
    spawn_with_env(socket, args, &[])
}

/// [`spawn_with`]に環境変数`env`を足して起動する
pub fn spawn_with_env(
    socket: &Path,
    args: &[&std::ffi::OsStr],
    env: &[(&str, std::ffi::OsString)],
) -> Child {
    Command::new(env!("CARGO_BIN_EXE_niwaterm-server"))
        .arg("--socket")
        .arg(socket)
        .args(args)
        .envs(env.iter().map(|(k, v)| (*k, v)))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        // NWSRV_STDERR=1でサーバーのログをテストの出力へ流す（調べるとき用）
        .stderr(if std::env::var_os("NWSRV_STDERR").is_some() {
            Stdio::inherit()
        } else {
            Stdio::null()
        })
        .spawn()
        .unwrap()
}

pub fn start() -> Server {
    start_with(&[])
}

pub fn start_with(args: &[&std::ffi::OsStr]) -> Server {
    start_with_env(args, &[])
}

/// [`start_with`]に環境変数`env`を足して起動する
pub fn start_with_env(args: &[&std::ffi::OsStr], env: &[(&str, std::ffi::OsString)]) -> Server {
    let socket = socket_path();
    let child = spawn_with_env(&socket, args, env);
    let server = Server { child, socket };
    let deadline = Instant::now() + Duration::from_secs(10);
    while Stream::connect(&server.socket).is_err() {
        assert!(Instant::now() < deadline, "server did not start listening");
        thread::sleep(Duration::from_millis(20));
    }
    server
}

pub fn hello(vt: Value) -> Value {
    json!({ "type": "hello", "protocol": niwaterm_protocol::PROTOCOL_VERSION, "vt": vt, "client": "test" })
}

/// 読み取りを別スレッドで行い、待つときに上限を付けられるようにした接続
pub struct Client {
    stream: Stream,
    frames: Receiver<Frame>,
    next_id: u64,
    /// `call`が答えを待つ間に届いた、サーバーからの知らせ（notify）
    pub notifications: Vec<Value>,
    paused: Arc<AtomicBool>,
}

impl Client {
    pub fn connect(socket: &Path) -> Self {
        Self::from_stream(Stream::connect(socket).unwrap())
    }

    /// 繋いだ接続（TCPブリッジなど）から作る
    pub fn from_stream(stream: Stream) -> Self {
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
            notifications: Vec::new(),
            paused,
        }
    }

    /// helloを送ってwelcomeを受ける
    pub fn attach(socket: &Path) -> Self {
        Self::connect(socket).handshake()
    }

    /// helloを送ってwelcomeを受ける
    pub fn handshake(self) -> Self {
        self.handshake_with(hello(Value::Null))
    }

    /// `hello`を送ってwelcomeを受ける
    pub fn handshake_with(mut self, hello: Value) -> Self {
        self.send(&hello);
        assert_eq!(self.receive().unwrap()["type"], "welcome");
        self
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
            if message["type"] == "notify" {
                self.notifications.push(message);
                continue;
            }
            if message["id"] == id {
                return message;
            }
        }
    }
}

/// テスト用の一時ディレクトリ。捨てるときに消す
pub struct TempDir(pub PathBuf);

impl TempDir {
    pub fn new(tag: &str) -> Self {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "nwsrv-{tag}-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// 新しいタブのシェル。テストで打つコマンドの書き方を揃えるため、ユーザーのシェルではなくこれにする
pub const TEST_SHELL: &str = if cfg!(windows) {
    "powershell.exe -NoProfile"
} else {
    "sh"
};

/// `shell.default`を[`TEST_SHELL`]にした設定ファイルと状態ディレクトリを渡してサーバーを起動する
pub fn start_with_shell(dir: &TempDir) -> Server {
    start_with_shell_and(dir, &[])
}

/// [`start_with_shell`]に`args`を足して起動する
pub fn start_with_shell_and(dir: &TempDir, args: &[&std::ffi::OsStr]) -> Server {
    let config = dir.0.join("niwaterm.config.ts");
    std::fs::write(
        &config,
        format!("export default {{ shell: {{ default: {TEST_SHELL:?} }} }};\n"),
    )
    .unwrap();
    let state = dir.0.join("state");
    start_with(
        &[
            "--config".as_ref(),
            config.as_os_str(),
            "--state-dir".as_ref(),
            state.as_os_str(),
        ]
        .into_iter()
        .chain(args.iter().copied())
        .collect::<Vec<_>>(),
    )
}

/// モデルを呼ぶ。答えの`result`を返す
pub fn model_call(client: &mut Client, method: &str, args: Value) -> Value {
    let answer = client.call(
        "model.call",
        json!({ "method": method, "args": args }),
        &mut Vec::new(),
    );
    assert_eq!(answer["type"], "result", "{method}: {answer}");
    answer["result"].clone()
}

/// フォーカス中のウィンドウの今のBoard
pub fn board(client: &mut Client) -> Value {
    let snap = client.call("model.snapshot", json!({}), &mut Vec::new())["result"].clone();
    let focused = snap["focusedWindowId"].clone();
    let window = snap["windows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["windowId"] == focused)
        .unwrap()
        .clone();
    window["state"]["workspace"]["board"].clone()
}

/// タブ`tab`へ大きさを伝えてシェルを起動させ、その端末の番号を返す
pub fn start_tab(client: &mut Client, tab: &str) -> String {
    model_call(client, "handleResize", json!([tab, 80, 24, 8, 18]));
    let deadline = Instant::now() + TIMEOUT;
    loop {
        if let Some(id) = board(client)["tabs"][tab]["terminalId"].as_str() {
            return id.to_owned();
        }
        assert!(Instant::now() < deadline, "tab {tab} did not start");
        thread::sleep(Duration::from_millis(20));
    }
}

/// フォーカス中のタイルの、表に出ているタブ
pub fn active_tab(client: &mut Client) -> (String, String) {
    let b = board(client);
    let tile = b["focusedTileId"].as_str().unwrap().to_owned();
    let tab = find_leaf(&b["layout"], &tile)["activeTabId"]
        .as_str()
        .unwrap()
        .to_owned();
    (tile, tab)
}

fn find_leaf(node: &Value, tile: &str) -> Value {
    if node["kind"] == "leaf" {
        return if node["id"] == tile {
            node.clone()
        } else {
            Value::Null
        };
    }
    [&node["first"], &node["second"]]
        .into_iter()
        .filter(|c| c.is_object())
        .map(|c| find_leaf(c, tile))
        .find(|v| !v.is_null())
        .unwrap_or(Value::Null)
}
/// クライアント側の端末の複製。並べ直しはGUIと同じ`Replicator`に任せる
#[derive(Default)]
pub struct Replica {
    pub term: Option<Terminal>,
    replicator: Replicator,
    pub snapshots: usize,
    /// 通し番号が合わなかった回数
    pub gaps: usize,
    pub resizes: usize,
    pub exit: Option<Option<i32>>,
}

impl Replica {
    pub fn apply(&mut self, payload: &[u8]) {
        match self.replicator.apply(payload) {
            Ok(None) => {}
            Ok(Some(Update::Snapshot(data))) => {
                self.term = Some(Terminal::restore(&data, 10_000, |_| {}).unwrap());
                self.snapshots += 1;
            }
            Ok(Some(Update::Output(data))) => {
                self.term
                    .as_mut()
                    .expect("output before snapshot")
                    .write(data);
            }
            Ok(Some(Update::Resize { cols, rows })) => {
                let term = self.term.as_mut().expect("resize before snapshot");
                term.resize(
                    cols,
                    rows,
                    CellSize {
                        width: 8,
                        height: 18,
                    },
                )
                .unwrap();
                self.resizes += 1;
            }
            Ok(Some(Update::Exit(code))) => self.exit = Some(code),
            Err(e) => {
                eprintln!("replica: {e}");
                self.gaps += 1;
                self.replicator.request_resync();
            }
        }
    }

    pub fn text(&self) -> String {
        self.term.as_ref().map(Terminal::text).unwrap_or_default()
    }
}

/// 1本の接続と、チャネルごとの複製
pub struct Viewer {
    pub client: Client,
    pub channel: u32,
    pub replica: Replica,
}

impl Viewer {
    pub fn attach(client: Client, id: &str, channel: u32) -> Self {
        let mut v = Self {
            client,
            channel,
            replica: Replica::default(),
        };
        let mut early = Vec::new();
        let answer = v.client.call(
            "terminal.attach",
            json!({ "id": id, "channel": channel }),
            &mut early,
        );
        assert_eq!(answer["type"], "result", "{answer}");
        for f in early {
            v.take(&f);
        }
        v
    }

    fn take(&mut self, frame: &Frame) {
        if frame.channel == self.channel {
            self.replica.apply(&frame.payload);
        } else {
            assert_eq!(frame.channel, CONTROL_CHANNEL, "frame on a foreign channel");
        }
    }

    /// `until`が満たされるまで読む
    pub fn read_until(&mut self, what: &str, until: impl Fn(&Replica) -> bool) {
        while !until(&self.replica) {
            let frame = match self.client.poll() {
                Some(Some(frame)) => frame,
                Some(None) => panic!("closed while waiting for {what}"),
                None => panic!(
                    "timed out waiting for {what} (snapshots {}, gaps {}); replica:\n{}",
                    self.replica.snapshots,
                    self.replica.gaps,
                    self.replica.text()
                ),
            };
            self.take(&frame);
        }
    }

    pub fn wait_text(&mut self, needle: &str) {
        self.read_until(needle, |r| r.text().contains(needle));
    }

    pub fn input(&mut self, text: &str) {
        let mut payload = vec![1u8];
        payload.extend_from_slice(text.as_bytes());
        self.client.send_frame(self.channel, &payload);
    }
}
