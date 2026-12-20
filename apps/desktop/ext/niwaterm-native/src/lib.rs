//! niwatermのRust拡張。`App.tsx`が`niwaterm-native`からimportするものを登録する。
//! TypeScriptの型定義は`.nsh/types/niwaterm-native.d.ts`へ生成される

mod config_types;
mod config_vm;
mod custom_view_server;
mod foreground;
mod ipc_server;
mod keyboard_layout;
mod paths;
mod server_conn;
mod server_launch;
mod session;
mod shell_run;
mod state_file;
mod terminal_pane;

// 端末の芯は`packages/term`のクレート。`crate::pty`・`crate::vt`で引けるようにしておく
pub use niwaterm_term::{pty, vt};
use nsh_core::prelude::*;

#[native_module("niwaterm-native")]
fn native(registry: &mut Registry) {
    registry
        .register::<terminal_pane::TerminalPane>()
        .class::<config_vm::ConfigVm>()
        .class::<config_vm::ConfigWatcher>()
        .class::<ipc_server::IpcServer>()
        .class::<server_conn::ServerConnection>()
        .class::<session::TermSession>()
        .class::<shell_run::ShellRun>()
        .module::<AppInfo>();
}

/// 起動中のアプリの名前と、設定・状態の置き場所。
#[module]
pub struct AppInfo;

#[module]
impl AppInfo {
    /// `niwaterm-wip`か`niwaterm-daily`。
    pub fn variant() -> String {
        paths::APP_VARIANT.to_owned()
    }

    /// IPCソケット・workspaces.jsonなどの置き場所。
    pub fn state_dir() -> String {
        paths::with_process_env(|env| paths::state_dir(env, paths::APP_VARIANT))
            .to_string_lossy()
            .into_owned()
    }

    /// 設定ファイル（niwaterm.config.ts）の置き場所。
    pub fn config_dir() -> String {
        paths::with_process_env(paths::config_dir)
            .to_string_lossy()
            .into_owned()
    }

    /// CLIが接続するIPCソケットのパス。
    pub fn socket_path() -> String {
        paths::with_process_env(|env| {
            paths::socket_path(&paths::state_dir(env, paths::APP_VARIANT))
        })
        .to_string_lossy()
        .into_owned()
    }

    /// 環境変数`NIWATERM_SERVER_SOCKET`で指定された、繋ぐサーバーのソケット。指定が無ければnull。
    /// 指定されたサーバーはGUIから起動しない。
    pub fn server_socket() -> Option<String> {
        std::env::var("NIWATERM_SERVER_SOCKET")
            .ok()
            .filter(|s| !s.is_empty())
    }

    /// 指定が無いときに繋ぐサーバーのソケット（状態ディレクトリ）。
    pub fn default_server_socket() -> String {
        paths::with_process_env(|env| {
            server_launch::socket_path(&paths::state_dir(env, paths::APP_VARIANT))
        })
        .to_string_lossy()
        .into_owned()
    }

    /// サーバーを`socket`で待ち受けるように起動する。状態・設定はこのGUIと同じものを使わせる。
    /// 待ち受けを始めるのは待たないので、繋げるまで試す。
    pub fn launch_server(socket: String) -> Result<(), String> {
        let (state_dir, config_dir) = paths::with_process_env(|env| {
            (
                paths::state_dir(env, paths::APP_VARIANT),
                paths::config_dir(env),
            )
        });
        let cli_env = ipc_server::cli_connection_env()
            .into_iter()
            .map(|(key, value)| {
                // サーバーはこのGUIより長く残ることがあり、ブリッジのポートは起動のたびに変わる。
                // 空にしておけば、CLIは今のポートをポートファイルから読む
                let value = if key == "NIWATERM_BRIDGE_PORT" {
                    String::new()
                } else {
                    value
                };
                (key, value)
            })
            .collect();
        server_launch::launch(&server_launch::LaunchOptions {
            socket: std::path::Path::new(&socket),
            state_dir: &state_dir,
            config: &config_dir.join("niwaterm.config.ts"),
            app_variant: paths::APP_VARIANT,
            cli_env,
        })
    }

    /// 端末の複製に使うlibghostty-vtの版（サーバーへのhelloで名乗る）。読み込めなければ例外。
    pub fn vt_version() -> Result<String, String> {
        crate::vt::build_info().map(|info| info.version)
    }

    /// 状態ディレクトリのファイル`name`（workspaces.jsonなど）を読む。無ければnull。
    pub fn read_state_file(name: String) -> Result<Option<String>, String> {
        state_file::read(&state_file::state_dir(), &name)
    }

    /// 状態ディレクトリのファイル`name`へ書く。前の中身は`<name>.bak`へ退避する。
    pub fn write_state_file(name: String, text: String) -> Result<(), String> {
        state_file::write(&state_file::state_dir(), &name, &text)
    }

    /// `path`がディレクトリとしてあるか（Boardに紐づけたワークツリーが消えていないかの確認）。
    pub fn dir_exists(path: String) -> bool {
        std::path::Path::new(&path).is_dir()
    }

    /// `path`がファイルとしてあるか（プロジェクトの`.niwaterm/config.ts`を読む前の確認）。
    pub fn file_exists(path: String) -> bool {
        std::path::Path::new(&path).is_file()
    }

    /// ホームディレクトリ（ステータスバーのcwdを`~`へ縮める）。分からなければ空文字列。
    pub fn home_dir() -> String {
        std::env::home_dir()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default()
    }

    /// 一時ファイルを置くディレクトリ（`popup open --capture-stdout`の受け渡し）。
    pub fn temp_dir() -> String {
        std::env::temp_dir().to_string_lossy().into_owned()
    }

    /// `path`の中身を文字列で読む（カスタムビューのHTML）。読めなければnull。
    pub fn read_text_file(path: String) -> Option<String> {
        std::fs::read_to_string(path).ok()
    }

    /// カスタムビューのHTMLファイル`path`を開くURL（127.0.0.1でそのディレクトリを配る）。
    /// HTMLからの相対パスの画像・CSS・JSも読める。ファイルが無い・配れないときはnull。
    pub fn custom_view_url(path: String) -> Option<String> {
        custom_view_server::url_for(std::path::Path::new(&path))
    }

    /// `path`の中身を読んで消す。無ければnull。
    pub fn take_file(path: String) -> Option<Vec<u8>> {
        let bytes = std::fs::read(&path).ok();
        let _ = std::fs::remove_file(&path);
        bytes
    }

    /// このアプリを前面のプロセスにする（Windowsのみ）。他のアプリが前面にいるときの`WindowRef.focus()`が
    /// OSに拒まれないよう、その直前に呼ぶ。
    pub fn take_foreground() {
        foreground::take();
    }

    /// アプリのプロセスID（`niwa ping`が返す）。
    pub fn pid() -> f64 {
        f64::from(std::process::id())
    }

    /// 文字`ch`を今のキーボード配列で打つキーの、nshが呼ぶ名前（`";"`・`"shift+;"`）。
    /// 配列から引けないとき（Windows以外・Ctrl等が要る文字）はnull。
    pub fn keystroke_for_char(ch: String) -> Option<String> {
        let mut chars = ch.chars();
        let (Some(c), None) = (chars.next(), chars.next()) else {
            return None;
        };
        let (key, shift) = keyboard_layout::key_for_char(c)?;
        Some(if shift {
            format!("shift+{key}")
        } else {
            key.to_string()
        })
    }

    /// 設定ファイルの`@niwaterm/config`として読ませるファイル（アプリが持つ版）。見つからなければnull。
    pub fn config_package_entry() -> Option<String> {
        niwaterm_config_vm::package_entry().map(|p| p.to_string_lossy().into_owned())
    }

    /// 設定ファイル向けの型定義を設定ディレクトリの`.niwaterm-types/`へ同期する。
    /// 同期したら"synced"、要らなければ"unchanged"、アプリが型定義を持っていなければ"missing"。
    /// 型定義は数MBあるので、起動を待たせないよう別スレッドで写す
    pub async fn sync_config_types() -> Result<String, String> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        std::thread::spawn(move || {
            let result = match config_types::build_dir() {
                None => Ok("missing".to_owned()),
                Some(build_dir) => {
                    let config_dir = paths::with_process_env(paths::config_dir);
                    match config_types::sync(&config_dir, &build_dir) {
                        Ok(true) => Ok("synced".to_owned()),
                        Ok(false) => Ok("unchanged".to_owned()),
                        Err(e) => Err(format!("{}: {e}", build_dir.display())),
                    }
                }
            };
            let _ = tx.send(result);
        });
        rx.await
            .unwrap_or_else(|_| Err("the sync was abandoned".to_owned()))
    }
}
