//! CLI（niwa）の要求を制御チャネルの`ipc.request`で受け、サーバーのモデルとattach中のGUIで答える

mod common;

use common::{Client, Server, TempDir, active_tab, start_with};
use serde_json::{Value, json};

const APP_VARIANT: &str = "niwaterm-test";

fn start(dir: &TempDir) -> Server {
    let state = dir.0.join("state");
    start_with(&[
        "--state-dir".as_ref(),
        state.as_os_str(),
        "--app-variant".as_ref(),
        APP_VARIANT.as_ref(),
    ])
}

/// CLIと同じ形のリクエストを送り、`ipc.request`の答え（status・headers・body）を返す
fn request(client: &mut Client, method: &str, path: &str, body: Option<Value>) -> Value {
    client.call(
        "ipc.request",
        ipc_params(method, path, body),
        &mut Vec::new(),
    )["result"]
        .clone()
}

fn ipc_params(method: &str, path: &str, body: Option<Value>) -> Value {
    let (path, query) = path.split_once('?').unwrap_or((path, ""));
    let query: serde_json::Map<String, Value> = query
        .split('&')
        .filter(|p| !p.is_empty())
        .map(|p| {
            let (k, v) = p.split_once('=').unwrap_or((p, ""));
            (k.to_owned(), Value::String(v.to_owned()))
        })
        .collect();
    json!({
        "method": method,
        "path": path,
        "query": query,
        "headers": { "Content-Type": "application/json" },
        "body": body.map(|b| b.to_string()).unwrap_or_default(),
    })
}

fn json_body(answer: &Value) -> Value {
    serde_json::from_str(answer["body"].as_str().unwrap()).unwrap()
}

#[test]
fn cli_requests_are_answered_by_the_server_model() {
    let dir = TempDir::new("ipc-model");
    let server = start(&dir);
    let mut cli = Client::attach(&server.socket);

    let ping = request(&mut cli, "GET", "/ping", None);
    assert_eq!(ping["status"], 200);
    assert_eq!(ping["headers"]["x-niwaterm-app-variant"], APP_VARIANT);
    assert_eq!(json_body(&ping)["pid"], server.child.id());

    // 一覧はサーバーのモデルの中身
    let (_, tab) = active_tab(&mut cli);
    let list = json_body(&request(&mut cli, "GET", "/list-tree", None));
    assert!(list.to_string().contains(&tab), "{list}");

    // CLIの操作でモデルが変わる
    let created = json_body(&request(&mut cli, "POST", "/new-workspace", None));
    let workspace = created["workspaceId"].as_str().unwrap().to_owned();
    let list = json_body(&request(&mut cli, "GET", "/list", None));
    assert!(list.to_string().contains(&workspace), "{list}");

    // 狙ったインスタンスでなければ処理しない
    let mut params = ipc_params("GET", "/ping", None);
    params["headers"]["x-niwaterm-expected-app-variant"] = json!("niwaterm-other");
    let other = cli.call("ipc.request", params, &mut Vec::new())["result"].clone();
    assert_eq!(other["status"], 421);
}

#[test]
fn malformed_requests_are_call_errors() {
    let dir = TempDir::new("ipc-malformed");
    let server = start(&dir);
    let mut cli = Client::attach(&server.socket);
    let answer = cli.call("ipc.request", json!({ "path": "/ping" }), &mut Vec::new());
    assert_eq!(answer["error"]["message"], "method must be a string");
}

#[test]
fn gui_features_go_to_the_attached_gui() {
    let dir = TempDir::new("ipc-gui");
    let server = start(&dir);
    let mut cli = Client::attach(&server.socket);
    let font = |cli: &mut Client| {
        request(
            cli,
            "POST",
            "/font-size",
            Some(json!({ "action": "increase" })),
        )
    };

    // GUIが居なければ答えられない
    let answer = font(&mut cli);
    assert_eq!(answer["status"], 503);
    assert_eq!(
        json_body(&answer),
        json!({ "ok": false, "error": "no GUI is attached" })
    );

    // 前面化はおまけなので、GUIが居なくてもタブの表示は通る
    let (_, tab) = active_tab(&mut cli);
    let shown = request(&mut cli, "POST", "/show-tab", Some(json!({ "tabId": tab })));
    assert_eq!(shown["status"], 200, "{shown}");

    // 名乗ったGUIへ回して、その答えを返す
    let mut gui = Client::attach(&server.socket);
    let registered = gui.call("gui.register", Value::Null, &mut Vec::new());
    assert_eq!(registered["result"], Value::Null);
    cli.send(&json!({
        "type": "call",
        "id": 100,
        "method": "ipc.request",
        "params": ipc_params("POST", "/font-size", Some(json!({ "action": "increase" }))),
    }));
    let asked = gui.receive().unwrap();
    assert_eq!(asked["type"], "call");
    assert_eq!(asked["method"], "gui.fontSize");
    assert_eq!(asked["params"], json!({ "action": "increase" }));
    gui.send(&json!({ "type": "result", "id": asked["id"], "result": 21 }));
    let answer = cli.receive().unwrap();
    assert_eq!(answer["id"], 100);
    assert_eq!(
        json_body(&answer["result"]),
        json!({ "ok": true, "fontSize": 21 })
    );

    // GUIが閉じたら、また答えられなくなる
    drop(gui);
    let deadline = std::time::Instant::now() + common::TIMEOUT;
    loop {
        let answer = font(&mut cli);
        if answer["status"] == 503 {
            break;
        }
        assert!(std::time::Instant::now() < deadline, "{answer}");
    }
}

#[test]
fn layouts_include_the_project_config() {
    let dir = TempDir::new("ipc-layouts");
    let server = start(&dir);
    let project = dir.0.join("project");
    std::fs::create_dir_all(project.join(".niwaterm")).unwrap();
    std::fs::create_dir_all(project.join("src")).unwrap();
    std::fs::write(
        project.join(".niwaterm").join("config.ts"),
        "export default { layouts: { from_project: { layout: { tabs: [{}] } } } };\n",
    )
    .unwrap();
    let mut cli = Client::attach(&server.socket);
    // .niwaterm/はcwdから上向きに探す
    let cwd = project.join("src");
    let path = format!("/layouts?cwd={}", cwd.to_string_lossy());
    let answer = request(&mut cli, "GET", &path, None);
    assert_eq!(answer["status"], 200, "{answer}");
    assert!(
        answer["body"].as_str().unwrap().contains("from_project"),
        "{answer}"
    );
}
