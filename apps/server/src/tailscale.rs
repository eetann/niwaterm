//! ホストPCに入れたTailscaleのCLIへの問い合わせ（ADR 0013）。
//!
//! ローカルAPIはOSごとに通り道が違う（Windowsはnamed pipe、macOSのアプリ版は別の口）ので、
//! `tailscale`のCLIを呼んでその違いを吸収させる。

use std::{
    io::Read,
    net::IpAddr,
    path::PathBuf,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

use serde_json::Value;

/// CLIの答えを待つ上限。tailscaledが応答しないときに、接続や待ち受けを止めたままにしない
const TIMEOUT: Duration = Duration::from_secs(5);

/// ホストのTailscaleの様子（`tailscale status --json`の`Self`）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostNode {
    /// tailnetのアカウントでの持ち主のユーザーID。表示名・ログイン名は変わりうるので数値で比べる
    pub user_id: u64,
    /// このデバイスのtailnetのアドレス（100.xとfd7a:...）
    pub addresses: Vec<IpAddr>,
}

/// PATHに無いときに探す、公式のインストーラーが置く場所
fn fallback_paths() -> Vec<PathBuf> {
    if cfg!(windows) {
        let base = std::env::var_os("ProgramFiles")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Program Files"));
        vec![base.join("Tailscale").join("tailscale.exe")]
    } else if cfg!(target_os = "macos") {
        // GUIから起動したサーバーのPATHには/usr/local/binなどが入っていないことがある。
        // App Store版・スタンドアロン版のアプリは、CLIをアプリの中に持っている
        vec![
            PathBuf::from("/Applications/Tailscale.app/Contents/MacOS/Tailscale"),
            PathBuf::from("/usr/local/bin/tailscale"),
            PathBuf::from("/opt/homebrew/bin/tailscale"),
        ]
    } else {
        vec![PathBuf::from("/usr/bin/tailscale")]
    }
}

/// `tailscale <args>`を動かして標準出力のJSONを返す
fn run(args: &[&str]) -> Result<Value, String> {
    let mut last = String::from("tailscale: command not found");
    for program in std::iter::once(PathBuf::from("tailscale")).chain(fallback_paths()) {
        match run_program(&program, args) {
            Ok(v) => return Ok(v),
            Err(Error::NotFound) => {}
            Err(Error::Failed(e)) => {
                last = e;
                break;
            }
        }
    }
    Err(last)
}

enum Error {
    NotFound,
    Failed(String),
}

fn run_program(program: &PathBuf, args: &[&str]) -> Result<Value, Error> {
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // コンソールを持たない子にコンソールウィンドウが割り当てられ、フォーカスを奪うのを防ぐ（CREATE_NO_WINDOW）
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let mut child = match command.spawn() {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(Error::NotFound),
        Err(e) => return Err(Error::Failed(format!("{}: {e}", program.display()))),
    };
    // 出力がパイプの容量を超えても詰まらないよう、待つ間も読み続ける
    let mut stdout = child.stdout.take().expect("piped stdout");
    let mut stderr = child.stderr.take().expect("piped stderr");
    let out = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        buf
    });
    let err = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr.read_to_end(&mut buf);
        buf
    });
    let deadline = Instant::now() + TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(Error::Failed(format!(
                    "tailscale {} did not answer within {}s",
                    args.join(" "),
                    TIMEOUT.as_secs()
                )));
            }
            Err(e) => return Err(Error::Failed(e.to_string())),
        }
    };
    let stdout = out.join().unwrap_or_default();
    let stderr = err.join().unwrap_or_default();
    if !status.success() {
        let message = String::from_utf8_lossy(&stderr).trim().to_owned();
        return Err(Error::Failed(format!(
            "tailscale {} failed: {}",
            args.join(" "),
            if message.is_empty() {
                status.to_string()
            } else {
                message
            }
        )));
    }
    serde_json::from_slice(&stdout).map_err(|e| {
        Error::Failed(format!(
            "tailscale {} printed bad JSON: {e}",
            args.join(" ")
        ))
    })
}

/// ホストのTailscaleの様子。ログインしていない・止まっているときはエラー
pub fn host_node() -> Result<HostNode, String> {
    parse_status(&run(&["status", "--json"])?)
}

/// 接続元`ip`の持ち主のユーザーID
pub fn owner_of(ip: IpAddr) -> Result<u64, String> {
    parse_whois(&run(&["whois", "--json", &ip.to_string()])?)
}

fn parse_status(status: &Value) -> Result<HostNode, String> {
    let state = status["BackendState"].as_str().unwrap_or("");
    if state != "Running" {
        return Err(format!(
            "Tailscale is not connected (state: {})",
            if state.is_empty() { "unknown" } else { state }
        ));
    }
    let node = &status["Self"];
    let user_id = node["UserID"]
        .as_u64()
        .filter(|id| *id != 0)
        .ok_or("tailscale status lacks Self.UserID")?;
    let addresses: Vec<IpAddr> = node["TailscaleIPs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str()?.parse().ok())
        .collect();
    if addresses.is_empty() {
        return Err("tailscale status lacks Self.TailscaleIPs".into());
    }
    Ok(HostNode { user_id, addresses })
}

fn parse_whois(whois: &Value) -> Result<u64, String> {
    // タグ付きのデバイスはユーザーではなくタグが持ち主で、UserProfileはどの人とも違うIDになる
    whois["UserProfile"]["ID"]
        .as_u64()
        .filter(|id| *id != 0)
        .ok_or_else(|| "tailscale whois lacks UserProfile.ID".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_the_host_owner_and_addresses() {
        let status = json!({
            "BackendState": "Running",
            "Self": {
                "UserID": 1234567,
                "TailscaleIPs": ["100.101.102.103", "fd7a:115c:a1e0::1"],
            },
        });
        let node = parse_status(&status).unwrap();
        assert_eq!(node.user_id, 1234567);
        assert_eq!(
            node.addresses,
            vec![
                "100.101.102.103".parse::<IpAddr>().unwrap(),
                "fd7a:115c:a1e0::1".parse().unwrap()
            ]
        );
    }

    #[test]
    fn refuses_a_host_that_is_not_connected() {
        let status =
            json!({ "BackendState": "NeedsLogin", "Self": { "UserID": 0, "TailscaleIPs": null } });
        assert!(parse_status(&status).unwrap_err().contains("NeedsLogin"));
        let status =
            json!({ "BackendState": "Running", "Self": { "UserID": 1, "TailscaleIPs": [] } });
        assert!(parse_status(&status).is_err());
    }

    #[test]
    fn reads_the_owner_of_a_peer() {
        let whois = json!({
            "Node": { "ID": 99, "User": 1234567 },
            "UserProfile": { "ID": 1234567, "LoginName": "me@example.com" },
        });
        assert_eq!(parse_whois(&whois).unwrap(), 1234567);
        assert!(parse_whois(&json!({ "Node": {} })).is_err());
    }
}
