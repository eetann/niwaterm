//! tailnetでの待ち受け（`server.remote.*`）を、偽の`tailscale`をPATHの先頭に置いて確かめる。
//! 偽の`tailscale`は127.0.0.1をホストのtailnetのアドレスとして答え、whoisの持ち主はテストが書き換える

#![cfg(unix)]

mod common;

use std::{
    ffi::OsString,
    net::TcpStream,
    os::unix::fs::PermissionsExt,
    path::Path,
    thread,
    time::{Duration, Instant},
};

use common::{Client, Server, TempDir, hello, start_with_env};
use serde_json::{Value, json};

/// ホストの持ち主のユーザーID
const HOST_USER: u64 = 1;

const FAKE_TAILSCALE: &str = r#"#!/bin/sh
dir=$(dirname "$0")
case "$1" in
  status) echo '{"BackendState":"Running","Self":{"UserID":1,"TailscaleIPs":["127.0.0.1"]}}' ;;
  whois) echo "{\"UserProfile\":{\"ID\":$(cat "$dir/owner")}}" ;;
  *) exit 1 ;;
esac
"#;

/// 偽の`tailscale`を置いたディレクトリ。接続元の持ち主を`owner`にする
fn fake_tailscale(dir: &TempDir, owner: u64) -> OsString {
    let bin = dir.0.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let script = bin.join("tailscale");
    std::fs::write(&script, FAKE_TAILSCALE).unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    set_owner(dir, owner);
    let path = std::env::var_os("PATH").unwrap_or_default();
    let mut joined = bin.into_os_string();
    joined.push(":");
    joined.push(path);
    joined
}

fn set_owner(dir: &TempDir, owner: u64) {
    std::fs::write(dir.0.join("bin").join("owner"), owner.to_string()).unwrap();
}

fn start(dir: &TempDir, path: &OsString) -> Server {
    let state = dir.0.join("state");
    start_with_env(
        &[
            "--state-dir".as_ref(),
            state.as_os_str(),
            "--app-variant".as_ref(),
            "niwaterm-remote-test".as_ref(),
        ],
        &[("PATH", path.clone())],
    )
}

fn call(client: &mut Client, method: &str, params: Value) -> Value {
    client.call(method, params, &mut Vec::new())
}

fn result(message: Value) -> Value {
    assert_eq!(message["type"], "result", "{message}");
    message["result"].clone()
}

/// 待ち受けているポート
fn open(client: &mut Client) -> u16 {
    let status = result(call(client, "server.remote.open", json!({})));
    assert_eq!(status["open"], true);
    let listening = status["listening"][0].as_str().unwrap().to_owned();
    assert!(listening.starts_with("127.0.0.1:"), "{listening}");
    status["port"].as_u64().unwrap() as u16
}

fn connect(port: u16) -> Client {
    Client::from_stream(TcpStream::connect(("127.0.0.1", port)).unwrap().into())
}

/// 閉じて、待ち受けていた番号が離れるまで待つ
fn close(client: &mut Client, port: u16) {
    result(call(client, "server.remote.close", Value::Null));
    wait_until(
        || TcpStream::connect(("127.0.0.1", port)).is_err(),
        "still listening after close",
    );
}

fn wait_until(mut f: impl FnMut() -> bool, what: &str) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !f() {
        assert!(Instant::now() < deadline, "{what}");
        thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn lets_in_only_devices_of_the_host_owner() {
    let dir = TempDir::new("remote");
    let path = fake_tailscale(&dir, HOST_USER);
    let server = start(&dir, &path);
    let mut local = Client::attach(&server.socket);
    let port = open(&mut local);

    let mut remote = connect(port).handshake();
    assert_eq!(result(call(&mut remote, "ping", Value::Null))["pong"], true);
    // 外から止めたり閉じたりすると、外からは開き直せない
    for method in [
        "server.shutdown",
        "server.remote.close",
        "server.remote.open",
    ] {
        let answer = call(&mut remote, method, json!({}));
        assert_eq!(answer["type"], "error", "{method}");
    }
    assert_eq!(
        result(call(&mut remote, "server.remote.show", Value::Null))["open"],
        true
    );

    set_owner(&dir, HOST_USER + 1);
    let mut stranger = connect(port);
    stranger.send(&hello(Value::Null));
    let reject = stranger.receive().unwrap();
    assert_eq!(reject["type"], "reject");
    assert_eq!(reject["reason"], "auth");
    assert_eq!(stranger.receive(), None);

    // 閉じたら、繋いでいた接続も切れ、新しくは繋がらない
    let status = result(call(&mut local, "server.remote.close", Value::Null));
    assert_eq!(status["open"], false);
    assert_eq!(remote.receive(), None);
    wait_until(
        || TcpStream::connect(("127.0.0.1", port)).is_err(),
        "still listening after close",
    );
}

#[test]
fn reopens_on_the_same_port_after_closing_and_stays_closed_over_a_restart() {
    let dir = TempDir::new("remote-close");
    let path = fake_tailscale(&dir, HOST_USER);
    let server = start(&dir, &path);
    let mut local = Client::attach(&server.socket);
    // 既定の番号はほかのテストと取り合うので、空いている番号を指して開く
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let status = result(call(
        &mut local,
        "server.remote.open",
        json!({ "port": port }),
    ));
    assert_eq!(status["port"], port);
    close(&mut local, port);
    // 閉じても番号は覚えていて、開き直すと同じ番号で開く（接続先として番号を覚えたクライアントのため）
    assert_eq!(open(&mut local), port);
    close(&mut local, port);
    drop(local);
    drop(server);

    // 閉じたまま起動し直したら開かない
    let server = start(&dir, &path);
    let mut local = Client::attach(&server.socket);
    thread::sleep(Duration::from_millis(300));
    let status = result(call(&mut local, "server.remote.show", Value::Null));
    assert_eq!(status["open"], false);
    assert_eq!(open(&mut local), port);
}

#[test]
fn reopens_on_the_same_port_after_a_restart() {
    let dir = TempDir::new("remote-restart");
    let path = fake_tailscale(&dir, HOST_USER);
    let server = start(&dir, &path);
    let port = open(&mut Client::attach(&server.socket));
    drop(server);

    let server = start(&dir, &path);
    let mut local = Client::attach(&server.socket);
    wait_until(
        || {
            let status = result(call(&mut local, "server.remote.show", Value::Null));
            status["listening"]
                .as_array()
                .is_some_and(|l| !l.is_empty())
        },
        "did not reopen after a restart",
    );
    let status = result(call(&mut local, "server.remote.show", Value::Null));
    assert_eq!(status["port"], port);
    connect(port).handshake();
}

#[test]
fn does_not_open_without_tailscale() {
    let dir = TempDir::new("remote-missing");
    // 偽の`tailscale`が何にも答えない
    let bin = dir.0.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let script = bin.join("tailscale");
    std::fs::write(&script, "#!/bin/sh\necho 'not running' >&2\nexit 1\n").unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let path: OsString = Path::new(&bin).as_os_str().to_owned();
    let server = start(&dir, &path);
    let mut local = Client::attach(&server.socket);
    let answer = call(&mut local, "server.remote.open", json!({}));
    assert_eq!(answer["type"], "error");
    assert!(
        answer["error"]["message"]
            .as_str()
            .unwrap()
            .contains("not running"),
        "{answer}"
    );
    let status = result(call(&mut local, "server.remote.show", Value::Null));
    assert_eq!(status["open"], false);
}
