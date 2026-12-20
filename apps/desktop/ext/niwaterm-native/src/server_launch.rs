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

/// 状態ディレクトリの中の、サーバーが待ち受けるソケット
pub fn socket_path(state_dir: &Path) -> PathBuf {
    state_dir.join("server.sock")
}

/// サーバーの実行ファイル。`NIWATERM_SERVER_EXE`で指定でき、無ければGUIの実行ファイルの隣
/// （パッケージ版はここに同梱する）。開発中のビルドはリポジトリのapps/server/target/を見る
fn executable() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("NIWATERM_SERVER_EXE").filter(|p| !p.is_empty()) {
        return Some(PathBuf::from(path));
    }
    let beside = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join(EXE_NAME)));
    beside.filter(|p| p.is_file()).or_else(dev_build)
}

/// リポジトリでビルドしたサーバー。`mise run start`はdebugでビルドするが、手元でreleaseを作ることも
/// あるので新しい方を使う
#[cfg(debug_assertions)]
fn dev_build() -> Option<PathBuf> {
    let target = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../server/target");
    ["debug", "release"]
        .iter()
        .map(|profile| target.join(profile).join(EXE_NAME))
        .filter_map(|p| Some((p.metadata().ok()?.modified().ok()?, p)))
        .max_by_key(|(modified, _)| *modified)
        .map(|(_, p)| p)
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
    /// タブのシェルへ渡すCLIの接続先（[`crate::ipc_server::cli_connection_env`]）
    pub cli_env: Vec<(String, String)>,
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
    // サーバーのタブのシェルはサーバーの環境変数を引き継ぐ。CLIの接続先はここで決める
    // （GUIの起動元から引き継いだ別のインスタンスの値を残さない）
    for (key, value) in &options.cli_env {
        command.env(key, value);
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
