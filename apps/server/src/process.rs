//! PTYを使わないワンショットの子プロセス（`__host.runProcess`）。設定の`niwa.shell.run`・gitへの問い合わせ・
//! WSLのディストロ探しに使う。起動コマンド（argv）はJS側がpackages/core/process-run.tsで組み立てて渡す。

use std::{
    path::PathBuf,
    process::{Command, Stdio},
};

use niwaterm_term::pty;
use serde_json::{Value, json};

/// `options`（`{ argv, cwd?, env? }`のJSON）で起動し、終わったら結果のJSON
/// （`{ exitCode, stdout, stderr }`か`{ error }`）を`done`へ渡す。`done`は別のスレッドから呼ばれる。
/// `base_env`は`options`の`env`より先に足す（同じ名前なら`options`が勝つ）
pub fn spawn(
    options: &str,
    base_env: &[(String, String)],
    done: impl FnOnce(String) + Send + 'static,
) {
    let child = match start(options, base_env) {
        Ok(child) => child,
        Err(error) => {
            done(json!({ "error": error }).to_string());
            return;
        }
    };
    let waiter = std::thread::Builder::new()
        .name("process".into())
        .spawn(move || {
            let result = match child.wait_with_output() {
                Ok(out) => json!({
                    "exitCode": out.status.code(),
                    "stdout": String::from_utf8_lossy(&out.stdout),
                    "stderr": String::from_utf8_lossy(&out.stderr),
                }),
                Err(e) => json!({ "error": e.to_string() }),
            };
            done(result.to_string());
        });
    if let Err(e) = waiter {
        eprintln!("[niwaterm-server] cannot wait for a process: {e}");
    }
}

fn start(options: &str, base_env: &[(String, String)]) -> Result<std::process::Child, String> {
    let options: Value =
        serde_json::from_str(options).map_err(|e| format!("bad process options: {e}"))?;
    let argv: Vec<String> = options["argv"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let Some((program, args)) = argv.split_first() else {
        return Err("argv must not be empty".into());
    };
    let extra: Vec<(String, String)> = base_env
        .iter()
        .cloned()
        .chain(
            options["env"]
                .as_object()
                .into_iter()
                .flatten()
                .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned()))),
        )
        .collect();
    let cwd = options["cwd"]
        .as_str()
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
    // 実行のたびに一瞬開いてフォーカスを奪うのを防ぐ（CREATE_NO_WINDOW）
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    command.spawn().map_err(|e| format!("{program}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn run(options: Value) -> Value {
        let (tx, rx) = mpsc::channel();
        spawn(&options.to_string(), &[], move |result| {
            let _ = tx.send(result);
        });
        let text = rx.recv_timeout(std::time::Duration::from_secs(10)).unwrap();
        serde_json::from_str(&text).unwrap()
    }

    #[test]
    fn returns_exit_code_and_output() {
        let argv = if cfg!(windows) {
            json!(["cmd.exe", "/C", "echo out& echo err 1>&2& exit 3"])
        } else {
            json!(["sh", "-c", "echo out; echo err >&2; exit 3"])
        };
        let result = run(json!({ "argv": argv }));
        assert_eq!(result["exitCode"], 3);
        assert_eq!(result["stdout"].as_str().unwrap().trim(), "out");
        assert_eq!(result["stderr"].as_str().unwrap().trim(), "err");
    }

    #[test]
    fn passes_env_and_cwd() {
        let dir = std::env::temp_dir();
        let argv = if cfg!(windows) {
            json!(["cmd.exe", "/C", "echo %NIWA_TEST%& cd"])
        } else {
            json!(["sh", "-c", "echo $NIWA_TEST; pwd"])
        };
        let result = run(json!({
            "argv": argv,
            "cwd": dir.to_string_lossy(),
            "env": { "NIWA_TEST": "hello" },
        }));
        let stdout = result["stdout"].as_str().unwrap();
        let mut lines = stdout.lines();
        assert_eq!(lines.next().unwrap().trim(), "hello");
        let cwd = PathBuf::from(lines.next().unwrap().trim());
        assert_eq!(cwd.canonicalize().unwrap(), dir.canonicalize().unwrap());
    }

    #[test]
    fn reports_spawn_failures() {
        let result = run(json!({ "argv": ["niwaterm-no-such-program"] }));
        assert!(
            result["error"]
                .as_str()
                .unwrap()
                .contains("niwaterm-no-such-program")
        );
        let result = run(json!({ "argv": [] }));
        assert_eq!(result["error"], "argv must not be empty");
    }
}
