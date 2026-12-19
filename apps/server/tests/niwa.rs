//! 設定の関数が呼ぶ`niwa.*`に、サーバーのモデル・子プロセスと、attach中のGUIで答える

mod common;

use std::{
    thread,
    time::{Duration, Instant},
};

use common::{
    Client, TEST_SHELL, TIMEOUT, TempDir, Viewer, active_tab, model_call, start_tab, start_with,
};
use serde_json::{Value, json};

/// ベルが鳴ったら、GUIに確かめ、コマンドを走らせ、その結果をタブ変数`bell`に残す設定で起動する
fn start(dir: &TempDir) -> common::Server {
    let config = dir.0.join("niwaterm.config.ts");
    std::fs::write(
        &config,
        format!(
            r#"export default {{
  shell: {{ default: {TEST_SHELL:?} }},
  keybindings: (niwa) => {{
    niwa.on("bell", async (event) => {{
      const ok = await niwa.ui.confirm({{ title: "bell" }});
      const run = await niwa.shell.run("echo hi");
      niwa.tab.var.set(event.tabId, "bell", `${{run.stdout.trim()}}:${{event.windowFocused}}:${{ok}}`);
    }});
  }},
}};
"#
        ),
    )
    .unwrap();
    let state = dir.0.join("state");
    start_with(&[
        "--config".as_ref(),
        config.as_os_str(),
        "--state-dir".as_ref(),
        state.as_os_str(),
    ])
}

fn ring(viewer: &mut Viewer) {
    viewer.input(if cfg!(windows) {
        "Write-Host -NoNewline ([char]7)\r"
    } else {
        "printf '\\007'\r"
    });
}

/// タブ変数`bell`が`expected`になるまで待つ。前の値は`clear`で消しておく
fn wait_bell(client: &mut Client, tab: &str, expected: &str) {
    let deadline = Instant::now() + TIMEOUT;
    loop {
        let var = model_call(client, "getTabVar", json!([tab, "bell"]));
        if var["value"] == expected {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "bell handler did not finish: {var}"
        );
        thread::sleep(Duration::from_millis(50));
    }
}

/// GUIのふりをして、届いた呼び出しに答える。`gui.ui.confirm`が届いたら返す
fn answer_gui_until_confirm(gui: &mut Client) -> Vec<String> {
    let mut methods = Vec::new();
    loop {
        let message = gui.receive().expect("the GUI should be asked");
        if message["type"] != "call" {
            continue;
        }
        let method = message["method"].as_str().unwrap().to_owned();
        let result = match method.as_str() {
            "gui.windowFocused" => json!(true),
            "gui.ui.confirm" => json!(true),
            _ => Value::Null,
        };
        gui.send(&json!({ "type": "result", "id": message["id"], "result": result }));
        let done = method == "gui.ui.confirm";
        methods.push(method);
        if done {
            return methods;
        }
    }
}

#[test]
fn bell_handlers_use_the_server_model_and_the_attached_gui() {
    let dir = TempDir::new("niwa-bell");
    let server = start(&dir);
    let mut client = Client::attach(&server.socket);
    // 設定を読み終えるまで待つ（読む前のベルは既定の処理になる）
    let deadline = Instant::now() + TIMEOUT;
    while client.call("config.status", json!({}), &mut Vec::new())["result"]["loaded"] != true {
        assert!(Instant::now() < deadline, "config was not loaded");
        thread::sleep(Duration::from_millis(50));
    }
    let (_, tab) = active_tab(&mut client);
    let terminal = start_tab(&mut client, &tab);
    let mut viewer = Viewer::attach(Client::attach(&server.socket), &terminal, 1);

    // GUIが居なければ、確かめるダイアログは閉じられたものとして答える
    ring(&mut viewer);
    wait_bell(&mut client, &tab, "hi:false:false");

    // 名乗ったGUIへフォーカスとダイアログを頼む
    let mut gui = Client::attach(&server.socket);
    gui.call("gui.register", Value::Null, &mut Vec::new());
    ring(&mut viewer);
    let asked = answer_gui_until_confirm(&mut gui);
    assert_eq!(asked, ["gui.windowFocused", "gui.ui.confirm"]);
    wait_bell(&mut client, &tab, "hi:true:true");
}

/// GUIで押されたキーの関数を、サーバーの設定VMで動かす
#[test]
fn keybinding_handlers_run_in_the_server_config() {
    let dir = TempDir::new("niwa-keybind");
    let config = dir.0.join("niwaterm.config.ts");
    std::fs::write(
        &config,
        format!(
            r#"export default {{
  shell: {{ default: {TEST_SHELL:?} }},
  keybindings: (niwa) => {{
    niwa.keybind("z", async () => {{
      const run = await niwa.shell.run("echo hi");
      const tab = niwa.tab.current();
      niwa.tab.var.set(tab.tabId, "bell", run.stdout.trim());
    }});
  }},
}};
"#
        ),
    )
    .unwrap();
    let server = start_with(&["--config".as_ref(), config.as_os_str()]);
    let mut client = Client::attach(&server.socket);
    let deadline = Instant::now() + TIMEOUT;
    while client.call("config.status", json!({}), &mut Vec::new())["result"]["loaded"] != true {
        assert!(Instant::now() < deadline, "config was not loaded");
        thread::sleep(Duration::from_millis(50));
    }
    let (_, tab) = active_tab(&mut client);

    let answer = client.call(
        "config.keybind.run",
        json!({ "table": "bindings", "key": "z" }),
        &mut Vec::new(),
    );
    assert_eq!(answer["result"], Value::Null, "{answer}");
    wait_bell(&mut client, &tab, "hi");

    let missing = client.call(
        "config.keybind.run",
        json!({ "table": "bindings", "key": "no-such-key" }),
        &mut Vec::new(),
    );
    assert!(missing["error"].is_object(), "{missing}");
}

/// ホバーボタンの項目の組み立て・実行を、サーバーの設定VMで行う
#[test]
fn hover_button_items_are_built_in_the_server_config() {
    let dir = TempDir::new("niwa-hover");
    let config = dir.0.join("niwaterm.config.ts");
    std::fs::write(
        &config,
        format!(
            r#"export default {{
  shell: {{ default: {TEST_SHELL:?} }},
  hoverButtons: [
    {{
      position: "right",
      show: (ctx) => ctx.vars.agent === "yes",
      items: async (ctx, niwa) => {{
        const run = await niwa.shell.run("echo hi");
        return [{{ label: run.stdout.trim(), run: () => niwa.tab.var.set(ctx.tabId, "bell", "ran") }}];
      }},
    }},
  ],
}};
"#
        ),
    )
    .unwrap();
    let server = start_with(&["--config".as_ref(), config.as_os_str()]);
    let mut client = Client::attach(&server.socket);
    let deadline = Instant::now() + TIMEOUT;
    while client.call("config.status", json!({}), &mut Vec::new())["result"]["loaded"] != true {
        assert!(Instant::now() < deadline, "config was not loaded");
        thread::sleep(Duration::from_millis(50));
    }
    let (_, tab) = active_tab(&mut client);
    let ctx = json!({ "tabId": tab, "vars": { "agent": "yes" } });

    let active = client.call(
        "config.hoverButtons.active",
        json!({ "contexts": [ctx] }),
        &mut Vec::new(),
    );
    assert_eq!(active["result"][&tab], json!(["right"]), "{active}");
    // 設定を解き直すと（WindowsではWSLのディストロが見つかった後など）組み立てた項目は捨てられるので、
    // 実行が効くまで組み立てからやり直す
    let deadline = Instant::now() + TIMEOUT;
    loop {
        let built = client.call(
            "config.hoverButtons.build",
            json!({ "ctx": ctx, "buttonId": "right" }),
            &mut Vec::new(),
        );
        let entry = &built["result"][0];
        assert_eq!(entry["label"], "hi", "{built}");
        let ran = client.call(
            "config.hoverButtons.run",
            json!({ "tabId": tab, "buttonId": "right", "entryId": entry["id"] }),
            &mut Vec::new(),
        );
        assert_eq!(ran["result"], Value::Null, "{ran}");
        let var = model_call(&mut client, "getTabVar", json!([tab, "bell"]));
        if var["value"] == "ran" {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "the hover item did not run: {var}"
        );
        thread::sleep(Duration::from_millis(100));
    }

    // CLIの`niwa tab hover list`（`ipc.request`）も同じく組み立てる
    model_call(&mut client, "setTabVar", json!([tab, "agent", "yes"]));
    let listed = client.call(
        "ipc.request",
        json!({
            "method": "GET",
            "path": "/list-hover-buttons",
            "query": { "tabId": tab },
            "headers": {},
            "body": "",
        }),
        &mut Vec::new(),
    );
    let body: Value = serde_json::from_str(listed["result"]["body"].as_str().unwrap()).unwrap();
    assert_eq!(body["buttons"][0]["items"][0]["label"], "hi", "{listed}");
}
