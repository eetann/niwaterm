//! CLI（niwa）の繋ぎ先としてのサーバー。WSLから繋ぐためのTCPブリッジと、タブのシェルへ渡す接続先

mod common;

use std::{
    net::TcpStream,
    time::{Duration, Instant},
};

use common::{
    Client, TempDir, Viewer, active_tab, hello, start_tab, start_with, start_with_shell_and,
};
use niwaterm_server::socket::Stream;
use serde_json::json;

const APP_VARIANT: &str = "niwaterm-test";

fn ping(client: &mut Client) -> serde_json::Value {
    client.call(
        "ipc.request",
        json!({ "method": "GET", "path": "/ping", "query": {}, "headers": {}, "body": "" }),
        &mut Vec::new(),
    )["result"]
        .clone()
}

/// サーバーが書いた`bridge-port`。unixのソケットで待ち受けた後に書くので、できるまで待つ
fn bridge_port(dir: &TempDir) -> u16 {
    let file = dir.0.join("state").join("bridge-port");
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        // 書いている途中の空のファイルは読み飛ばす
        if let Some(port) = std::fs::read_to_string(&file)
            .ok()
            .and_then(|text| text.trim().parse().ok())
        {
            return port;
        }
        assert!(Instant::now() < deadline, "bridge-port is not written");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// サーバーが書いた`bridge-token`。`bridge-port`より先に書く
fn bridge_token(dir: &TempDir) -> String {
    std::fs::read_to_string(dir.0.join("state").join("bridge-token")).unwrap()
}

fn hello_with_token(token: &str) -> serde_json::Value {
    let mut hello = hello(serde_json::Value::Null);
    hello["auth"] = json!({ "type": "token", "token": token });
    hello
}

fn connect_bridge(dir: &TempDir) -> Client {
    let tcp = TcpStream::connect(("127.0.0.1", bridge_port(dir))).unwrap();
    Client::from_stream(Stream::from(tcp))
}

fn start_bridge(dir: &TempDir) -> common::Server {
    let state = dir.0.join("state");
    start_with(&[
        "--state-dir".as_ref(),
        state.as_os_str(),
        "--app-variant".as_ref(),
        APP_VARIANT.as_ref(),
        "--bridge".as_ref(),
    ])
}

#[test]
fn the_bridge_accepts_the_same_protocol_over_tcp() {
    let dir = TempDir::new("bridge");
    let server = start_bridge(&dir);
    let port = bridge_port(&dir);
    let token = bridge_token(&dir);
    let tcp = TcpStream::connect(("127.0.0.1", port)).unwrap();
    let mut cli = Client::from_stream(Stream::from(tcp)).handshake_with(hello_with_token(&token));
    let answer = ping(&mut cli);
    assert_eq!(answer["status"], 200);
    assert_eq!(answer["headers"]["x-niwaterm-app-variant"], APP_VARIANT);

    // unix domain socketの接続と同じモデルを見る
    let mut local = Client::attach(&server.socket);
    assert_eq!(ping(&mut local)["body"], answer["body"]);
}

#[test]
fn the_bridge_rejects_hello_without_the_token() {
    let dir = TempDir::new("bridge-auth");
    let server = start_bridge(&dir);
    for hello in [hello(serde_json::Value::Null), hello_with_token("wrong")] {
        let mut cli = connect_bridge(&dir);
        cli.send(&hello);
        let answer = cli.receive().unwrap();
        assert_eq!(answer["type"], "reject");
        assert_eq!(answer["reason"], "auth");
    }
    // unix domain socketはOSのファイルの権限で守られているので、トークンを求めない
    Client::attach(&server.socket);
}

#[test]
fn without_the_bridge_no_port_file_is_written() {
    let dir = TempDir::new("no-bridge");
    let state = dir.0.join("state");
    let server = start_with(&["--state-dir".as_ref(), state.as_os_str()]);
    let mut cli = Client::attach(&server.socket);
    assert_eq!(ping(&mut cli)["status"], 200);
    assert!(!state.join("bridge-port").exists());
    assert!(!state.join("bridge-token").exists());
}

/// タブの中で叩いたCLIが、このサーバーへ繋ぐ
#[test]
fn tabs_get_the_connection_to_this_server() {
    let dir = TempDir::new("tab-env");
    let server = start_with_shell_and(
        &dir,
        &[
            "--app-variant".as_ref(),
            APP_VARIANT.as_ref(),
            "--bridge".as_ref(),
        ],
    );
    let mut control = Client::attach(&server.socket);
    let (_, tab) = active_tab(&mut control);
    let id = start_tab(&mut control, &tab);
    let mut viewer = Viewer::attach(Client::attach(&server.socket), &id, 1);
    let line = if cfg!(windows) {
        "Write-Output ('en'+'v ' + (Split-Path -Leaf $env:NIWATERM_SOCKET) + ' ' + $env:NIWATERM_APP_VARIANT + ' ' + $env:NIWATERM_BRIDGE_PORT + ' ' + $env:NIWATERM_BRIDGE_TOKEN.Substring(0, 8) + ' ' + $env:NIWATERM_TAB_ID)\r"
    } else {
        "printf 'en''v %s %s %s %.8s %s\\n' \"${NIWATERM_SOCKET##*/}\" \"$NIWATERM_APP_VARIANT\" \"$NIWATERM_BRIDGE_PORT\" \"$NIWATERM_BRIDGE_TOKEN\" \"$NIWATERM_TAB_ID\"\r"
    };
    // トークンは長く端末の幅で折り返されるので、先頭だけ比べる
    viewer.input(line);
    let socket_name = server.socket.file_name().unwrap().to_string_lossy();
    viewer.wait_text(&format!(
        "\nenv {socket_name} {APP_VARIANT} {} {} {tab}",
        bridge_port(&dir),
        &bridge_token(&dir)[..8]
    ));
}
