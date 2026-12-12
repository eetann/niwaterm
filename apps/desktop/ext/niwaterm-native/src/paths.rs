//! 設定ディレクトリ・状態ディレクトリの解決。Electrobun版のsrc/bun/app-paths.ts・src/bun/config.tsと、
//! CLIのpackages/cli/src/ipc-client.ts・config-dir.tsに同じ規則があり、変えるときは全部揃える

use std::path::{Path, PathBuf};

/// ビルド時に決まったアプリ名（`niwaterm-wip`か`niwaterm-daily`）
pub const APP_VARIANT: &str = env!("NIWATERM_APP_VARIANT");

/// 解決に使う環境の値。テストで差し替えられるように、環境変数・OS・ホームを引数で受け取る
pub struct Env<'a> {
    pub var: &'a dyn Fn(&str) -> Option<String>,
    pub windows: bool,
    pub home: &'a Path,
}

impl Env<'_> {
    fn non_empty(&self, key: &str) -> Option<String> {
        (self.var)(key).filter(|v| !v.is_empty())
    }
}

/// IPCソケット・workspaces.jsonなどの置き場所。NIWATERM_STATE_DIRはE2Eテストが起動ごとに
/// 使い捨てのディレクトリへ隔離するための口
pub fn state_dir(env: &Env, variant: &str) -> PathBuf {
    if let Some(dir) = env.non_empty("NIWATERM_STATE_DIR") {
        return absolute(&dir);
    }
    if env.windows {
        // %APPDATA%はログオンセッションに必ず設定されるが、サービス起動等で欠ける場合に備えて既定値を持つ
        let app_data = env
            .non_empty("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| env.home.join("AppData").join("Roaming"));
        return app_data.join(variant);
    }
    env.home
        .join("Library")
        .join("Application Support")
        .join(variant)
}

/// 設定ファイル（niwaterm.config.ts）の置き場所。wip/dailyで共通で、NIWATERM_CONFIG_DIRで
/// 開発中のビルドにだけ別の設定を読ませられる
pub fn config_dir(env: &Env) -> PathBuf {
    if let Some(dir) = env.non_empty("NIWATERM_CONFIG_DIR") {
        return absolute(&dir);
    }
    env.home.join(".config").join("niwaterm")
}

pub fn socket_path(state_dir: &Path) -> PathBuf {
    state_dir.join("niwaterm.sock")
}

// 相対パスはアプリのcwd基準になり予測しづらいが、Electrobun版のresolve()に合わせて受け付ける
fn absolute(dir: &str) -> PathBuf {
    std::path::absolute(dir).unwrap_or_else(|_| PathBuf::from(dir))
}

/// 実行中のプロセスの環境で解決する
pub fn with_process_env<T>(f: impl FnOnce(&Env) -> T) -> T {
    let home = std::env::home_dir().unwrap_or_default();
    let var = |key: &str| std::env::var(key).ok();
    f(&Env {
        var: &var,
        windows: cfg!(windows),
        home: &home,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn resolve<T>(vars: &[(&str, &str)], windows: bool, f: impl FnOnce(&Env) -> T) -> T {
        let map: HashMap<String, String> = vars
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        let var = move |key: &str| map.get(key).cloned();
        let home = PathBuf::from("/home/u");
        f(&Env {
            var: &var,
            windows,
            home: &home,
        })
    }

    #[test]
    fn state_dir_is_per_variant_on_macos() {
        let dir = resolve(&[], false, |e| state_dir(e, "niwaterm-wip"));
        assert_eq!(
            dir,
            PathBuf::from("/home/u/Library/Application Support/niwaterm-wip")
        );
    }

    #[test]
    fn state_dir_uses_appdata_on_windows() {
        let dir = resolve(&[("APPDATA", "/appdata")], true, |e| {
            state_dir(e, "niwaterm-daily")
        });
        assert_eq!(dir, PathBuf::from("/appdata/niwaterm-daily"));
    }

    #[test]
    fn state_dir_falls_back_without_appdata() {
        let dir = resolve(&[], true, |e| state_dir(e, "niwaterm-wip"));
        assert_eq!(
            dir,
            PathBuf::from("/home/u/AppData/Roaming/niwaterm-wip")
        );
    }

    #[test]
    fn state_dir_override_wins() {
        let dir = resolve(
            &[("NIWATERM_STATE_DIR", "/tmp/e2e"), ("APPDATA", "/appdata")],
            true,
            |e| state_dir(e, "niwaterm-wip"),
        );
        assert_eq!(dir, std::path::absolute("/tmp/e2e").unwrap());
    }

    #[test]
    fn empty_override_is_ignored() {
        let dir = resolve(&[("NIWATERM_CONFIG_DIR", "")], false, config_dir);
        assert_eq!(dir, PathBuf::from("/home/u/.config/niwaterm"));
    }

    #[test]
    fn config_dir_override_wins() {
        let dir = resolve(&[("NIWATERM_CONFIG_DIR", "/cfg")], false, config_dir);
        assert_eq!(dir, std::path::absolute("/cfg").unwrap());
    }

    #[test]
    fn socket_is_in_state_dir() {
        assert_eq!(
            socket_path(Path::new("/s")),
            PathBuf::from("/s/niwaterm.sock")
        );
    }
}
