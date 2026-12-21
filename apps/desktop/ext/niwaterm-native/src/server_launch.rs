//! GUIが繋ぐサーバー（apps/server、ADR 0011）の置き場所と起動。サーバーはGUIと切り離したプロセスで起動し、
//! GUIを閉じても残せるようにする（止めるかどうかはGUIを閉じるときに決める）。

use std::fs::File;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[cfg(windows)]
const EXE_NAME: &str = "niwaterm-server.exe";
#[cfg(not(windows))]
const EXE_NAME: &str = "niwaterm-server";

/// サーバーの標準出力・標準エラーを書くファイル（状態ディレクトリ）。起動のたびに作り直す
const LOG_FILE: &str = "server.log";

pub use niwaterm_protocol::paths::socket_path;

/// サーバーの実行ファイル。`NIWATERM_SERVER_EXE`で指定でき、無ければGUIの実行ファイルの隣
/// （パッケージ版はここに同梱する）。開発中のビルドはリポジトリのapps/server/target/debug/を見る
fn executable() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("NIWATERM_SERVER_EXE").filter(|p| !p.is_empty()) {
        return Some(PathBuf::from(path));
    }
    let beside = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join(EXE_NAME)));
    beside.filter(|p| p.is_file()).or_else(dev_build)
}

/// 起動するはずのサーバーの実行ファイルを見分ける値（[`niwaterm_protocol::executable_stamp`]）。見つからなければNone
pub fn executable_stamp() -> Option<String> {
    executable().and_then(|exe| niwaterm_protocol::executable_stamp(&exe))
}

/// リポジトリでビルドしたサーバー（`mise run start`がdebugでビルドする）。releaseはlibghostty-vtを
/// 実行ファイルの隣にしか探さないので、リポジトリのtarget/からは動かない
#[cfg(debug_assertions)]
fn dev_build() -> Option<PathBuf> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../server/target/debug")
        .join(EXE_NAME);
    path.is_file().then_some(path)
}

#[cfg(not(debug_assertions))]
fn dev_build() -> Option<PathBuf> {
    None
}

pub struct LaunchOptions<'a> {
    pub socket: &'a Path,
    pub state_dir: &'a Path,
    pub config: &'a Path,
    pub app_variant: &'a str,
}

/// このGUIが繋ぐサーバーのソケット。環境変数`NIWATERM_SERVER_SOCKET`で指定でき、無ければ状態ディレクトリの`server.sock`
pub fn current_socket() -> PathBuf {
    match std::env::var_os("NIWATERM_SERVER_SOCKET").filter(|s| !s.is_empty()) {
        Some(socket) => PathBuf::from(socket),
        None => crate::paths::with_process_env(|env| {
            socket_path(&crate::paths::state_dir(env, crate::paths::APP_VARIANT))
        }),
    }
}

/// GUIが動かす子プロセス（シェルのプロファイル探しなど）へ渡す、niwa CLIの接続先をこのインスタンスの
/// サーバーへ固定する環境変数（wipとdailyを同時に動かしたときの混線を防ぐ）。タブのシェルにはサーバーが
/// 自分で同じものを渡す。ブリッジのポート・トークンは空にし、WSLのCLIには今の値を`bridge-port`・
/// `bridge-token`から読ませる
pub fn cli_connection_env() -> Vec<(String, String)> {
    vec![
        (
            "NIWATERM_SOCKET".to_owned(),
            current_socket().to_string_lossy().into_owned(),
        ),
        ("NIWATERM_BRIDGE_PORT".to_owned(), String::new()),
        ("NIWATERM_BRIDGE_TOKEN".to_owned(), String::new()),
        (
            "NIWATERM_APP_VARIANT".to_owned(),
            crate::paths::APP_VARIANT.to_owned(),
        ),
    ]
}

/// サーバーを起動する。待ち受けを始めるのは待たない（呼び出し元が繋げるまで試す）
pub fn launch(options: &LaunchOptions) -> Result<(), String> {
    let exe = executable().ok_or_else(|| {
        format!("{EXE_NAME}が見つかりません（開発中はapps/serverでcargo buildする）")
    })?;
    std::fs::create_dir_all(options.state_dir)
        .map_err(|e| format!("{}を作れません: {e}", options.state_dir.display()))?;
    let log_path = options.state_dir.join(LOG_FILE);
    let log =
        File::create(&log_path).map_err(|e| format!("{}を開けません: {e}", log_path.display()))?;
    let log_err = log
        .try_clone()
        .map_err(|e| format!("{}を開けません: {e}", log_path.display()))?;
    let mut command = Command::new(&exe);
    command
        .arg("--socket")
        .arg(options.socket)
        .arg("--state-dir")
        .arg(options.state_dir)
        .arg("--config")
        .arg(options.config)
        .arg("--app-variant")
        .arg(options.app_variant)
        .stdin(Stdio::null())
        .stdout(log)
        .stderr(log_err);
    // WSLのCLIはWindowsのunix domain socketへ繋げないので、TCPでも待ち受けさせる
    if cfg!(windows) {
        command.arg("--bridge");
    }
    command.env_remove("NIWATERM_SERVER_SOCKET");
    spawn_detached(&mut command).map_err(|e| format!("{}を起動できません: {e}", exe.display()))
}

/// GUIの終わり方（ウィンドウを閉じる・強制終了・起動元の端末のCtrl+C）にサーバーを巻き込まない
#[cfg(unix)]
fn spawn_detached(command: &mut Command) -> std::io::Result<()> {
    use std::os::unix::process::CommandExt;
    command.process_group(0).spawn().map(|_| ())
}

#[cfg(windows)]
fn spawn_detached(command: &mut Command) -> std::io::Result<()> {
    use std::os::windows::process::CommandExt;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
    // コンソールを持たせない。サーバーには要らず、CREATE_NO_WINDOWの見えないコンソールでもconhost.exeが
    // 1つ余計に動く。見えるコンソールなら一瞬ウィンドウが開いてniwatermがフォーカスを失う
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    let flags = CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS;
    // GUIが閉じると中のプロセスを終わらせるジョブ（`nsh run`の開発ホストなど）の中にいると、
    // サーバーも道連れになる。ジョブから抜けて起動し、抜けるのを許さないジョブならそのまま起動する
    match command
        .creation_flags(flags | CREATE_BREAKAWAY_FROM_JOB)
        .spawn()
    {
        Ok(_) => Ok(()),
        Err(_) => command.creation_flags(flags).spawn().map(|_| ()),
    }
}

/// 状態ディレクトリの記録（`server-processes.json`）にあるサーバーを強制終了する。止めたか（記録が無ければfalse）。
/// 版が違って話せない古いサーバーを入れ替えるときの最後の手段で、端末に残ったプロセスは次に起動したサーバーが片付ける
pub fn kill_recorded_server(state_dir: &Path) -> Result<bool, String> {
    let path = state_dir.join(niwaterm_protocol::paths::PROCESS_RECORD_FILE);
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(format!("{}: {e}", path.display())),
    };
    let pid = serde_json::from_str::<serde_json::Value>(&text)
        .ok()
        .and_then(|v| v["pid"].as_u64())
        .and_then(|p| u32::try_from(p).ok())
        .ok_or_else(|| format!("{}の形が読めません", path.display()))?;
    kill_process(pid)?;
    Ok(true)
}

#[cfg(unix)]
fn kill_process(pid: u32) -> Result<(), String> {
    let pid = libc::pid_t::try_from(pid).map_err(|e| e.to_string())?;
    if unsafe { libc::kill(pid, libc::SIGKILL) } == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error().to_string())
    }
}

#[cfg(windows)]
fn kill_process(pid: u32) -> Result<(), String> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_TERMINATE, TerminateProcess};
    let handle = unsafe { OpenProcess(PROCESS_TERMINATE, 0, pid) };
    if handle.is_null() {
        return Err(std::io::Error::last_os_error().to_string());
    }
    let ok = unsafe { TerminateProcess(handle, 1) } != 0;
    let error = std::io::Error::last_os_error();
    unsafe { CloseHandle(handle) };
    if ok { Ok(()) } else { Err(error.to_string()) }
}
