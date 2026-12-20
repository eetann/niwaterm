//! PTYを使わないワンショットのシェルコマンド（`niwa.shell.run`）。nshの`process.run`は環境変数を
//! 絞り、30秒で打ち切るため、タブと同じ環境で動かすユーザーのコマンドには使えない。
//! 起動コマンド（argv）はアプリ側がpackages/core/shell-command.tsで組み立てて渡す。

use std::path::PathBuf;
use std::process::{Command, Stdio};

use nsh_core::{JsonValue, prelude::*};
use serde_json::json;
use tokio::sync::oneshot;

use crate::pty;

/// 動いているシェルコマンド1つ。`wait`で終わるのを待つ。
#[class]
pub struct ShellRun {
    /// `wait`が持ち出した後はNone
    result: Option<oneshot::Receiver<JsonValue>>,
}

#[class]
impl ShellRun {
    /// `{ argv: string[], cwd?: string, env?: Record<string, string> }`で起動する。
    /// cwdが無ければホームディレクトリで動かす。
    pub fn new(options: JsonValue) -> Result<Self, String> {
        let argv: Vec<String> = options
            .get("argv")
            .and_then(JsonValue::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|v| v.as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        let Some((program, args)) = argv.split_first() else {
            return Err("argv must not be empty".into());
        };
        // タブ（session.rs）と同じく、中で叩くniwa CLIの接続先をこのインスタンスへ固定する
        let mut extra = crate::server_launch::cli_connection_env();
        extra.extend(
            options
                .get("env")
                .and_then(JsonValue::as_object)
                .into_iter()
                .flatten()
                .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned()))),
        );
        let cwd = options
            .get("cwd")
            .and_then(JsonValue::as_str)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .or_else(std::env::home_dir)
            .unwrap_or_else(|| PathBuf::from("."));
        let term = std::env::var("TERM").unwrap_or_else(|_| "xterm-256color".into());
        let env = pty::build_env(
            std::env::vars_os(),
            &argv,
            &term,
            &extra,
            &pty::process_env_context(),
        );

        let mut command = Command::new(program);
        command
            .args(args)
            .current_dir(cwd)
            .env_clear()
            .envs(env)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // コンソールを持たない子（wsl.exe・powershell.exe）にコンソールウィンドウが割り当てられ、
        // 実行のたびに一瞬開いてniwatermからフォーカスを奪うのを防ぐ（CREATE_NO_WINDOW）
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        let child = command.spawn().map_err(|e| format!("{program}: {e}"))?;

        let (tx, rx) = oneshot::channel();
        std::thread::spawn(move || {
            let result = match child.wait_with_output() {
                Ok(out) => json!({
                    "exitCode": out.status.code(),
                    "stdout": String::from_utf8_lossy(&out.stdout),
                    "stderr": String::from_utf8_lossy(&out.stderr),
                }),
                Err(e) => json!({ "error": e.to_string() }),
            };
            let _ = tx.send(result);
        });
        Ok(Self { result: Some(rx) })
    }

    /// 終わるのを待ち、`{ exitCode: number | null, stdout, stderr }`を返す。
    /// 待てなかったら`{ error }`。2回目以降はnull。
    pub async fn wait(this: Instance<Self>) -> JsonValue {
        let Some(rx) = this.with_mut(|s| s.result.take()) else {
            return JsonValue::Null;
        };
        rx.await
            .unwrap_or_else(|_| json!({ "error": "the command was abandoned" }))
    }
}
