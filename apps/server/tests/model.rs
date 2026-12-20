//! サーバーがワークスペースのモデルを持ち、モデルの操作から端末を起動し、状態を保存・復元するかを確かめる

mod common;

use std::{
    thread,
    time::{Duration, Instant},
};

use common::{
    Client, TIMEOUT, TempDir, active_tab, board, model_call, start_tab, start_with_shell,
};
use serde_json::{Value, json};

/// `until`が満たされるまで待つ
fn wait_for<T>(what: &str, mut until: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + TIMEOUT;
    loop {
        if let Some(v) = until() {
            return v;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        thread::sleep(Duration::from_millis(50));
    }
}

fn leaves(node: &Value) -> usize {
    if node["kind"] == "leaf" {
        1
    } else {
        leaves(&node["first"]) + leaves(&node["second"])
    }
}

#[test]
fn subscribers_hear_about_changes() {
    let dir = TempDir::new("subscribe");
    let server = start_with_shell(&dir);
    let mut client = Client::attach(&server.socket);
    let first = client.call("model.subscribe", json!({}), &mut Vec::new());
    assert!(first["result"]["windows"].is_array());

    let (tile, _) = active_tab(&mut client);
    let split = model_call(&mut client, "splitTile", json!([tile, "vertical"]));
    assert!(split["tabId"].is_string(), "{split}");

    let changed = client
        .notifications
        .iter()
        .rev()
        .find(|m| m["method"] == "model.changed")
        .map(|m| m["params"].clone())
        .expect("no model.changed");
    let layout = &changed["windows"][0]["state"]["workspace"]["board"]["layout"];
    assert_eq!(leaves(layout), 2, "{layout}");
}

#[test]
fn initial_commands_run_once_the_shell_is_ready() {
    let dir = TempDir::new("initial");
    let server = start_with_shell(&dir);
    let mut client = Client::attach(&server.socket);
    let (_, tab) = active_tab(&mut client);
    start_tab(&mut client, &tab);
    let command = if cfg!(windows) {
        "Write-Output ('ran'+'ok')"
    } else {
        "printf 'ran''ok\\n'"
    };
    model_call(&mut client, "sendInitialCommand", json!([tab, command]));
    wait_for("the command output", || {
        let text = model_call(&mut client, "getTabText", json!([tab]));
        text.as_str()?.contains("\nranok").then_some(())
    });
}

#[test]
fn the_layout_survives_a_restart() {
    let dir = TempDir::new("persist");
    let state = dir.0.join("state").join("workspaces.json");
    {
        let server = start_with_shell(&dir);
        let mut client = Client::attach(&server.socket);
        let (tile, _) = active_tab(&mut client);
        model_call(&mut client, "splitTile", json!([tile, "horizontal"]));
        wait_for("the saved state", || {
            let text = std::fs::read_to_string(&state).ok()?;
            text.contains("\"split\"").then_some(())
        });
    }
    let server = start_with_shell(&dir);
    let mut client = Client::attach(&server.socket);
    assert_eq!(leaves(&board(&mut client)["layout"]), 2);
}

/// 切れるまで読み、届いた`server.exiting`の理由を返す
fn exiting_reason(client: &mut Client) -> Option<String> {
    let mut reason = client
        .notifications
        .iter()
        .find(|m| m["method"] == "server.exiting")
        .and_then(|m| m["params"]["reason"].as_str().map(str::to_owned));
    while let Some(message) = client.receive() {
        if message["method"] == "server.exiting" {
            reason = message["params"]["reason"].as_str().map(str::to_owned);
        }
    }
    reason
}

#[test]
fn closing_the_last_tab_stops_the_server() {
    let dir = TempDir::new("last");
    let mut server = start_with_shell(&dir);
    let mut client = Client::attach(&server.socket);
    client.call("model.subscribe", json!({}), &mut Vec::new());
    let (_, tab) = active_tab(&mut client);
    start_tab(&mut client, &tab);
    // 最後のタブはcloseTabでは閉じない。シェルが終わるとタブが閉じる
    model_call(&mut client, "handleInput", json!([tab, "exit\r"]));
    let status = wait_for("the server to exit", || server.child.try_wait().unwrap());
    assert!(status.success());
    assert_eq!(exiting_reason(&mut client).as_deref(), Some("allClosed"));
}

#[test]
fn shutdown_saves_the_state_and_stops_the_server() {
    let dir = TempDir::new("shutdown");
    let state = dir.0.join("state").join("workspaces.json");
    let mut server = start_with_shell(&dir);
    let mut client = Client::attach(&server.socket);
    client.call("model.subscribe", json!({}), &mut Vec::new());
    let (tile, _) = active_tab(&mut client);
    model_call(&mut client, "splitTile", json!([tile, "horizontal"]));
    // 保存を待たずに止めても、止まる前に書き切る
    let answer = client.call("server.shutdown", json!(null), &mut Vec::new());
    assert_eq!(answer["type"], "result", "{answer}");
    let status = wait_for("the server to exit", || server.child.try_wait().unwrap());
    assert!(status.success());
    assert_eq!(exiting_reason(&mut client).as_deref(), Some("shutdown"));
    let saved = std::fs::read_to_string(&state).unwrap();
    assert!(saved.contains("\"split\""), "{saved}");
}

#[test]
fn unknown_model_methods_are_errors() {
    let dir = TempDir::new("unknown");
    let server = start_with_shell(&dir);
    let mut client = Client::attach(&server.socket);
    let answer = client.call(
        "model.call",
        json!({ "method": "noSuchMethod" }),
        &mut Vec::new(),
    );
    assert_eq!(
        answer["error"]["message"],
        "unknown model method: noSuchMethod"
    );
}
