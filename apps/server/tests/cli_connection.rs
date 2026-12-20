//! CLI（niwa）の繋ぎ先としてのサーバー。WSLから繋ぐためのTCPブリッジと、タブのシェルへ渡す接続先

mod common;

use std::{
    net::TcpStream,
    time::{Duration, Instant},
};

use common::{Client, TempDir, Viewer, active_tab, start_tab, start_with, start_with_shell_and};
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

#[test]
fn the_bridge_accepts_the_same_protocol_over_tcp() {
    let dir = TempDir::new("bridge");
    let state = dir.0.join("state");
    let server = start_with(&[
        "--state-dir".as_ref(),
        state.as_os_str(),
        "--app-variant".as_ref(),
        APP_VARIANT.as_ref(),
        "--bridge".as_ref(),
    ]);
    let tcp = TcpStream::connect(("127.0.0.1", bridge_port(&dir))).unwrap();
    let mut cli = Client::from_stream(Stream::from(tcp)).handshake();
    let answer = ping(&mut cli);
    assert_eq!(answer["status"], 200);
    assert_eq!(answer["headers"]["x-niwaterm-app-variant"], APP_VARIANT);

    // unix domain socketの接続と同じモデルを見る
    let mut local = Client::attach(&server.socket);
    assert_eq!(ping(&mut local)["body"], answer["body"]);
}

#[test]
fn without_the_bridge_no_port_file_is_written() {
    let dir = TempDir::new("no-bridge");
    let state = dir.0.join("state");
    let server = start_with(&["--state-dir".as_ref(), state.as_os_str()]);
    let mut cli = Client::attach(&server.socket);
    assert_eq!(ping(&mut cli)["status"], 200);
    assert!(!state.join("bridge-port").exists());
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
        "Write-Output ('en'+'v ' + (Split-Path -Leaf $env:NIWATERM_SOCKET) + ' ' + $env:NIWATERM_APP_VARIANT + ' ' + $env:NIWATERM_BRIDGE_PORT + ' ' + $env:NIWATERM_TAB_ID)\r"
    } else {
        "printf 'en''v %s %s %s %s\\n' \"${NIWATERM_SOCKET##*/}\" \"$NIWATERM_APP_VARIANT\" \"$NIWATERM_BRIDGE_PORT\" \"$NIWATERM_TAB_ID\"\r"
    };
    viewer.input(line);
    let socket_name = server.socket.file_name().unwrap().to_string_lossy();
    viewer.wait_text(&format!(
        "\nenv {socket_name} {APP_VARIANT} {} {tab}",
        bridge_port(&dir)
    ));
}
