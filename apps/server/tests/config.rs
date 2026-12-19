//! `--config`で渡した設定ファイルをサーバーが評価し、保存したら読み直すかを確かめる

mod common;

use std::{
    path::PathBuf,
    thread,
    time::{Duration, Instant},
};

use common::{Client, TIMEOUT, start_with};
use serde_json::{Value, json};

struct Dir(PathBuf);

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn status(client: &mut Client) -> Value {
    let answer = client.call("config.status", json!({}), &mut Vec::new());
    answer["result"].clone()
}

/// 状態が`until`を満たすまで問い合わせ続ける
fn wait_status(client: &mut Client, what: &str, until: impl Fn(&Value) -> bool) -> Value {
    let deadline = Instant::now() + TIMEOUT;
    loop {
        let s = status(client);
        if until(&s) {
            return s;
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for {what}: {s}"
        );
        thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn evaluates_the_config_and_reloads_it_on_save() {
    let dir = Dir(std::env::temp_dir().join(format!("nwsrv-config-{}", std::process::id())));
    let _ = std::fs::remove_dir_all(&dir.0);
    std::fs::create_dir_all(&dir.0).unwrap();
    let entry = dir.0.join("niwaterm.config.ts");
    std::fs::write(
        &entry,
        "import { defineConfig } from '@niwaterm/config';\nexport default defineConfig({});\n",
    )
    .unwrap();

    let server = start_with(&["--config".as_ref(), entry.as_os_str()]);
    let mut client = Client::attach(&server.socket);
    let s = wait_status(&mut client, "first load", |s| s["loaded"] == true);
    assert_eq!(s["error"], Value::Null);

    // 壊すと誤りを知らせるが、読めていた設定は使い続ける
    std::fs::write(&entry, "export default {\n").unwrap();
    let s = wait_status(&mut client, "error", |s| s["error"].is_string());
    assert_eq!(s["loaded"], true);

    std::fs::write(&entry, "export default {};\n").unwrap();
    wait_status(&mut client, "recovery", |s| s["error"].is_null());
}

#[test]
fn without_config_nothing_is_loaded() {
    let server = start_with(&[]);
    let mut client = Client::attach(&server.socket);
    assert_eq!(
        status(&mut client),
        json!({ "entry": null, "loaded": false, "error": null })
    );
}
