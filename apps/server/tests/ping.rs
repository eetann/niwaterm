//! 実行ファイルを起動し、unix socket越しにハンドシェイクと制御の呼び出しを確かめる

mod common;

use std::{
    thread,
    time::{Duration, Instant},
};

use common::{Client, Server, hello, socket_path, spawn, start};
use serde_json::{Value, json};

#[test]
fn ping_round_trip() {
    let server = start();
    let mut client = Client::connect(&server.socket);
    client.send(&hello(Value::Null));
    let welcome = client.receive().unwrap();
    assert_eq!(welcome["type"], "welcome");
    assert_eq!(welcome["protocol"], niwaterm_protocol::PROTOCOL_VERSION);
    assert!(welcome["vt"].is_string());

    client.send(&json!({ "type": "call", "id": 1, "method": "ping" }));
    assert_eq!(
        client.receive().unwrap(),
        json!({ "type": "result", "id": 1, "result": { "pong": true } })
    );

    client.send(&json!({ "type": "call", "id": 2, "method": "nothing" }));
    assert_eq!(
        client.receive().unwrap(),
        json!({ "type": "error", "id": 2, "error": { "message": "unknown method: nothing" } })
    );
}

#[test]
fn several_clients_get_their_own_answers() {
    let server = start();
    let mut clients: Vec<Client> = (0..3).map(|_| Client::attach(&server.socket)).collect();
    for (i, c) in clients.iter_mut().enumerate() {
        c.send(&json!({ "type": "call", "id": i, "method": "ping" }));
    }
    for (i, c) in clients.iter_mut().enumerate() {
        assert_eq!(c.receive().unwrap()["id"], i);
    }
}

#[test]
fn rejects_mismatched_vt_and_closes() {
    let server = start();
    let mut client = Client::connect(&server.socket);
    client.send(&hello(json!("not-a-real-version")));
    let reject = client.receive().unwrap();
    assert_eq!(reject["type"], "reject");
    assert_eq!(reject["reason"], "vt");
    assert_eq!(client.receive(), None);
}

#[test]
fn rejects_call_before_hello() {
    let server = start();
    let mut client = Client::connect(&server.socket);
    client.send(&json!({ "type": "call", "id": 1, "method": "ping" }));
    assert_eq!(client.receive().unwrap()["reason"], "handshake");
    assert_eq!(client.receive(), None);
}

#[test]
fn second_server_does_not_steal_socket() {
    let server = start();
    let status = spawn(&server.socket).wait().unwrap();
    assert!(!status.success());
    // 先に居たサーバーはそのまま応答する
    Client::attach(&server.socket);
}

#[test]
fn replaces_stale_socket_file() {
    let socket = socket_path();
    std::fs::write(&socket, b"").unwrap();
    let child = spawn(&socket);
    let server = Server { child, socket };
    let deadline = Instant::now() + Duration::from_secs(10);
    while niwaterm_server::socket::Stream::connect(&server.socket).is_err() {
        assert!(Instant::now() < deadline, "server did not start listening");
        thread::sleep(Duration::from_millis(20));
    }
    Client::attach(&server.socket);
}

#[test]
fn old_http_clients_get_a_readable_refusal() {
    use std::io::{Read, Write};
    let server = start();
    let mut stream = niwaterm_server::socket::Stream::connect(&server.socket).unwrap();
    stream
        .write_all(b"POST /ping HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n")
        .unwrap();
    let mut response = Vec::new();
    let _ = stream.read_to_end(&mut response);
    let text = String::from_utf8_lossy(&response);
    assert!(text.starts_with("HTTP/1.1 426 "), "{text}");
    assert!(text.contains("niwa CLIが古く"), "{text}");
}

#[test]
fn welcome_names_the_server_executable_and_status_reports_the_server() {
    let server = start();
    let mut client = Client::connect(&server.socket);
    client.send(&hello(Value::Null));
    let welcome = client.receive().unwrap();
    let version = welcome["server"].as_str().unwrap();
    assert!(version.contains('+'), "{version}");

    let mut streams = Vec::new();
    let status = client.call("server.status", Value::Null, &mut streams)["result"].clone();
    assert_eq!(status["pid"], server.child.id());
    assert_eq!(status["version"], version);
    assert_eq!(status["clients"][0]["client"], "test");
    assert_eq!(status["terminals"], 0);
}
