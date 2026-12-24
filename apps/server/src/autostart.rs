//! ログインしたときにサーバーを起動させる登録（`server.autostart.*`）。登録はOSのものをそのまま使い、
//! PCごとに決まる（設定ファイルはPCの間で共有されることがあるため、そこには置かない）。
//!
//! - Windows: HKCUの`Run`へ、`conhost.exe --headless`経由でサーバーを起動するコマンドを書く。
//!   サーバーはコンソールのアプリなので、そのまま起動するとコンソールのウィンドウが開いたままになる
//! - macOS: `~/Library/LaunchAgents`へplistを置く。launchdは次にログインしたときに読む
//!
//! 起動するコマンドは、今動いているサーバー自身の実行ファイルと引数から作る。GUIが起動したサーバーなら、
//! GUIと同じ状態・設定の置き場所がそのまま引き継がれる。出力を受け取る相手がいないので、`--log`で
//! 状態ディレクトリの`server.log`へ書かせる

use std::path::{Path, PathBuf};

use serde_json::{Value, json};

/// サーバーの出力を書くファイル（GUIが起動したときと同じ）
pub const LOG_FILE: &str = "server.log";

/// 今動いているサーバーと同じ引数で、出力を`log`へ書くよう起動するコマンド（実行ファイルを先頭に含む）
pub fn server_command(exe: &Path, args: &[String], log: &Path) -> Vec<String> {
    let mut command = vec![exe.to_string_lossy().into_owned()];
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        if arg == "--log" {
            rest.next();
            continue;
        }
        command.push(arg.clone());
    }
    command.push("--log".into());
    command.push(log.to_string_lossy().into_owned());
    command
}

/// 登録の名前。アプリ名（wip・dailyなど）ごとに分ける
pub fn entry_name(app_variant: &str) -> String {
    format!("{app_variant}-server")
}

/// Windowsのコマンドラインの1つの引数。空白・引用符を含むものは引用符で囲み、中の引用符と直前の`\`を逃がす
pub fn quote_windows_arg(arg: &str) -> String {
    if !arg.is_empty() && !arg.contains([' ', '\t', '"']) {
        return arg.to_owned();
    }
    let mut out = String::from("\"");
    let mut backslashes = 0;
    for c in arg.chars() {
        match c {
            '\\' => backslashes += 1,
            '"' => {
                out.push_str(&"\\".repeat(backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            _ => {
                out.push_str(&"\\".repeat(backslashes));
                out.push(c);
                backslashes = 0;
            }
        }
    }
    out.push_str(&"\\".repeat(backslashes * 2));
    out.push('"');
    out
}

/// Windowsの`Run`へ書くコマンドライン。コンソールのウィンドウを出さずに起動するため`conhost --headless`を挟む
pub fn windows_run_command(conhost: &str, command: &[String]) -> String {
    let mut parts = vec![quote_windows_arg(conhost), "--headless".to_owned()];
    parts.extend(command.iter().map(|a| quote_windows_arg(a)));
    parts.join(" ")
}

fn xml_escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// macOSの`~/Library/LaunchAgents`へ置くplist
pub fn launch_agent_plist(label: &str, command: &[String]) -> String {
    let args: String = command
        .iter()
        .map(|a| format!("    <string>{}</string>\n", xml_escape(a)))
        .collect();
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{}</string>
  <key>ProgramArguments</key>
  <array>
{args}  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
</dict>
</plist>
"#,
        xml_escape(label)
    )
}

/// `server.autostart.*`の答え（packages/protocol/src/autostart.tsの`AutostartStatus`）
fn status(enabled: bool, command: Option<String>) -> Value {
    json!({ "enabled": enabled, "command": command })
}

/// ログインしたときに起動するよう登録してあるか
pub fn show(app_variant: &str) -> Result<Value, String> {
    let registered = os::read(&entry_name(app_variant))?;
    Ok(status(registered.is_some(), registered))
}

/// 登録する（`enabled`）か、外す。登録するコマンドは今動いているサーバーから作る
pub fn set(app_variant: &str, state_dir: Option<&Path>, enabled: bool) -> Result<Value, String> {
    let name = entry_name(app_variant);
    if !enabled {
        os::remove(&name)?;
        return Ok(status(false, None));
    }
    let state_dir = state_dir.ok_or("the server has no state directory to write its log to")?;
    let exe = std::env::current_exe().map_err(|e| format!("cannot find the server: {e}"))?;
    let args: Vec<String> = std::env::args().skip(1).collect();
    let command = server_command(&exe, &args, &state_dir.join(LOG_FILE));
    let written = os::write(&name, &command)?;
    Ok(status(true, Some(written)))
}

/// `~/Library/LaunchAgents`のplist。テストでは置き場所を差し替える
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn launch_agents_dir() -> Option<PathBuf> {
    std::env::home_dir().map(|home| home.join("Library").join("LaunchAgents"))
}

#[cfg(target_os = "macos")]
mod os {
    use super::{launch_agent_plist, launch_agents_dir};

    fn label(name: &str) -> String {
        format!("com.niwaterm.{name}")
    }

    fn plist_path(name: &str) -> Result<std::path::PathBuf, String> {
        let dir = launch_agents_dir().ok_or("cannot find the home directory")?;
        Ok(dir.join(format!("{}.plist", label(name))))
    }

    pub fn read(name: &str) -> Result<Option<String>, String> {
        let path = plist_path(name)?;
        Ok(path.is_file().then(|| path.to_string_lossy().into_owned()))
    }

    /// 次にログインしたときに読まれる。今の起動中には読ませない（読ませるともう1つサーバーが起動するため）
    pub fn write(name: &str, command: &[String]) -> Result<String, String> {
        let path = plist_path(name)?;
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        std::fs::write(&path, launch_agent_plist(&label(name), command))
            .map_err(|e| format!("cannot write {}: {e}", path.display()))?;
        Ok(path.to_string_lossy().into_owned())
    }

    /// 動いているサーバーは止めない（launchdから外すと、launchdが起動したサーバーを止めるため）
    pub fn remove(name: &str) -> Result<(), String> {
        let path = plist_path(name)?;
        match std::fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("cannot remove {}: {e}", path.display())),
        }
    }
}

#[cfg(windows)]
mod os {
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{
        HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ, RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW,
    };

    use super::windows_run_command;

    const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn read(name: &str) -> Result<Option<String>, String> {
        let key = wide(RUN_KEY);
        let value = wide(name);
        let mut size: u32 = 0;
        let rc = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                value.as_ptr(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut size,
            )
        };
        if rc == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        if rc != ERROR_SUCCESS {
            return Err(format!("cannot read the Run key: error {rc}"));
        }
        let mut buf = vec![0u16; (size as usize).div_ceil(2)];
        let rc = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                value.as_ptr(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                buf.as_mut_ptr().cast(),
                &mut size,
            )
        };
        if rc != ERROR_SUCCESS {
            return Err(format!("cannot read the Run key: error {rc}"));
        }
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        Ok(Some(String::from_utf16_lossy(&buf[..len])))
    }

    pub fn write(name: &str, command: &[String]) -> Result<String, String> {
        let system_dir = std::env::var_os("SystemRoot")
            .map(|root| std::path::PathBuf::from(root).join("System32"))
            .unwrap_or_else(|| std::path::PathBuf::from(r"C:\Windows\System32"));
        let conhost = system_dir.join("conhost.exe");
        let line = windows_run_command(&conhost.to_string_lossy(), command);
        let key = wide(RUN_KEY);
        let value = wide(name);
        let data = wide(&line);
        let rc = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                value.as_ptr(),
                REG_SZ,
                data.as_ptr().cast(),
                (data.len() * 2) as u32,
            )
        };
        if rc != ERROR_SUCCESS {
            return Err(format!("cannot write the Run key: error {rc}"));
        }
        Ok(line)
    }

    pub fn remove(name: &str) -> Result<(), String> {
        let key = wide(RUN_KEY);
        let value = wide(name);
        let rc = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), value.as_ptr()) };
        if rc == ERROR_SUCCESS || rc == ERROR_FILE_NOT_FOUND {
            Ok(())
        } else {
            Err(format!("cannot remove from the Run key: error {rc}"))
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod os {
    const UNSUPPORTED: &str = "starting the server at login is supported on Windows and macOS";

    pub fn read(_name: &str) -> Result<Option<String>, String> {
        Ok(None)
    }

    pub fn write(_name: &str, _command: &[String]) -> Result<String, String> {
        Err(UNSUPPORTED.into())
    }

    pub fn remove(_name: &str) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_command_keeps_the_running_arguments_and_logs_to_the_state_directory() {
        let args = [
            "--app-variant",
            "niwaterm-wip",
            "--log",
            "old.log",
            "--bridge",
        ]
        .map(String::from);
        let command = server_command(
            Path::new("/app/niwaterm-server"),
            &args,
            Path::new("/s/server.log"),
        );
        assert_eq!(
            command,
            [
                "/app/niwaterm-server",
                "--app-variant",
                "niwaterm-wip",
                "--bridge",
                "--log",
                "/s/server.log"
            ]
        );
    }

    #[test]
    fn quotes_windows_arguments_only_when_needed() {
        assert_eq!(quote_windows_arg("--bridge"), "--bridge");
        assert_eq!(
            quote_windows_arg(r"C:\Program Files\niwaterm\server.exe"),
            r#""C:\Program Files\niwaterm\server.exe""#
        );
        assert_eq!(quote_windows_arg(r#"a"b"#), r#""a\"b""#);
        assert_eq!(
            quote_windows_arg(r"C:\dir with space\"),
            r#""C:\dir with space\\""#
        );
        assert_eq!(quote_windows_arg(""), r#""""#);
    }

    #[test]
    fn windows_runs_the_server_through_a_headless_console() {
        let line = windows_run_command(
            r"C:\Windows\System32\conhost.exe",
            &[r"C:\a b\niwaterm-server.exe".into(), "--bridge".into()],
        );
        assert_eq!(
            line,
            r#"C:\Windows\System32\conhost.exe --headless "C:\a b\niwaterm-server.exe" --bridge"#
        );
    }

    #[test]
    fn the_launch_agent_runs_the_command_at_login() {
        let plist =
            launch_agent_plist("com.niwaterm.x", &["/a&b/server".into(), "--bridge".into()]);
        assert!(plist.contains("<string>com.niwaterm.x</string>"));
        assert!(plist.contains("<string>/a&amp;b/server</string>"));
        assert!(plist.contains("<key>RunAtLoad</key>\n  <true/>"));
    }

    #[test]
    fn names_the_entry_per_app_variant() {
        assert_ne!(entry_name("niwaterm-wip"), entry_name("niwaterm-daily"));
    }
}
