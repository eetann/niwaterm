//! niwatermのRust拡張。`App.tsx`が`niwaterm-native`からimportするものを登録する。
//! TypeScriptの型定義は`.nsh/types/niwaterm-native.d.ts`へ生成される

mod config_vm;
mod paths;
pub mod pty;
mod terminal_pane;
pub mod vt;

use nsh_core::prelude::*;

#[native_module("niwaterm-native")]
fn native(registry: &mut Registry) {
    registry
        .register::<terminal_pane::TerminalPane>()
        .class::<config_vm::ConfigVm>()
        .class::<config_vm::ConfigWatcher>()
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

    /// 設定ファイルの`@niwaterm/config`として読ませるファイル（アプリが持つ版）。見つからなければnull。
    pub fn config_package_entry() -> Option<String> {
        config_vm::config_package_entry().map(|p| p.to_string_lossy().into_owned())
    }
}
