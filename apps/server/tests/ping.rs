//! 実行ファイルを起動し、unix socket越しにハンドシェイクと制御の呼び出しを確かめる

use std::{
    io::Write,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::atomic::{AtomicU32, Ordering},
    thread,
    time::{Duration, Instant},
};

use niwaterm_server::{
    frame::{self, CONTROL_CHANNEL},
    socket::Stream,
};
use serde_json::{Value, json};

fn socket_path() -> PathBuf {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    // AF_UNIXのパスは108バイトまでなので、深い一時ディレクトリを避けて短く付ける
    std::env::temp_dir().join(format!(
        "nwsrv-{}-{}.sock",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ))
}

struct Server {
    child: Child,
    socket: PathBuf,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_file(&self.socket);
    }
}

fn spawn(socket: &Path) -> Child {
    Command::new(env!("CARGO_BIN_EXE_niwaterm-server"))
        .arg("--socket")
        .arg(socket)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap()
}

fn start() -> Server {
    let socket = socket_path();
    let child = spawn(&socket);
    let server = Server { child, socket };
    let deadline = Instant::now() + Duration::from_secs(10);
    while Stream::connect(&server.socket).is_err() {
        assert!(Instant::now() < deadline, "server did not start listening");
        thread::sleep(Duration::from_millis(20));
    }
    server
}

fn send(stream: &mut Stream, message: &Value) {
    stream
        .write_all(&frame::encode(
            CONTROL_CHANNEL,
            message.to_string().as_bytes(),
        ))
        .unwrap();
}

fn receive(stream: &mut Stream) -> Option<Value> {
    let frame = frame::read(stream).unwrap()?;
    assert_eq!(frame.channel, CONTROL_CHANNEL);
    Some(serde_json::from_slice(&frame.payload).unwrap())
}

fn hello(vt: Value) -> Value {
    json!({ "type": "hello", "protocol": 1, "vt": vt, "client": "test" })
}

#[test]
fn ping_round_trip() {
    let server = start();
    let mut stream = Stream::connect(&server.socket).unwrap();
    send(&mut stream, &hello(Value::Null));
    let welcome = receive(&mut stream).unwrap();
    assert_eq!(welcome["type"], "welcome");
    assert_eq!(welcome["protocol"], 1);
    assert!(welcome["vt"].is_string());

    send(
        &mut stream,
        &json!({ "type": "call", "id": 1, "method": "ping" }),
    );
    assert_eq!(
        receive(&mut stream).unwrap(),
        json!({ "type": "result", "id": 1, "result": { "pong": true } })
    );

    send(
        &mut stream,
        &json!({ "type": "call", "id": 2, "method": "nothing" }),
    );
    assert_eq!(
        receive(&mut stream).unwrap(),
        json!({ "type": "error", "id": 2, "error": { "message": "unknown method: nothing" } })
    );
}

#[test]
fn several_clients_get_their_own_answers() {
    let server = start();
    let mut streams: Vec<Stream> = (0..3)
        .map(|_| Stream::connect(&server.socket).unwrap())
        .collect();
    for s in &mut streams {
        send(s, &hello(Value::Null));
        assert_eq!(receive(s).unwrap()["type"], "welcome");
    }
    for (i, s) in streams.iter_mut().enumerate() {
        send(s, &json!({ "type": "call", "id": i, "method": "ping" }));
    }
    for (i, s) in streams.iter_mut().enumerate() {
        assert_eq!(receive(s).unwrap()["id"], i);
    }
}

#[test]
fn rejects_mismatched_vt_and_closes() {
    let server = start();
    let mut stream = Stream::connect(&server.socket).unwrap();
    send(&mut stream, &hello(json!("not-a-real-version")));
    let reject = receive(&mut stream).unwrap();
    assert_eq!(reject["type"], "reject");
    assert_eq!(reject["reason"], "vt");
    assert_eq!(receive(&mut stream), None);
}

#[test]
fn rejects_call_before_hello() {
    let server = start();
    let mut stream = Stream::connect(&server.socket).unwrap();
    send(
        &mut stream,
        &json!({ "type": "call", "id": 1, "method": "ping" }),
    );
    assert_eq!(receive(&mut stream).unwrap()["reason"], "handshake");
    assert_eq!(receive(&mut stream), None);
}

#[test]
fn second_server_does_not_steal_socket() {
    let server = start();
    let status = spawn(&server.socket).wait().unwrap();
    assert!(!status.success());
    // 先に居たサーバーはそのまま応答する
    let mut stream = Stream::connect(&server.socket).unwrap();
    send(&mut stream, &hello(Value::Null));
    assert_eq!(receive(&mut stream).unwrap()["type"], "welcome");
}

#[test]
fn replaces_stale_socket_file() {
    let socket = socket_path();
    std::fs::write(&socket, b"").unwrap();
    let child = spawn(&socket);
    let server = Server { child, socket };
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Ok(mut stream) = Stream::connect(&server.socket) {
            send(&mut stream, &hello(Value::Null));
            assert_eq!(receive(&mut stream).unwrap()["type"], "welcome");
            break;
        }
        assert!(Instant::now() < deadline, "server did not start listening");
        thread::sleep(Duration::from_millis(20));
    }
}
