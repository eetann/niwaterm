//! ユーザーが書く設定ファイル（niwaterm.config.ts）を評価する、設定専用のQuickJS。
//! GUI（nshのRust拡張）にもサーバーにも依存せず、両方から使う。
//!
//! 設定ファイルはアプリ・サーバーのJSとは別のRuntimeで評価し、TypeScriptはoxcで変換しながら
//! モジュールローダーで読む。値はJSONで受け渡し、設定VMの関数は`{"$fn": id}`の目印で表す。
//! 引数の`{"$niwa": true}`は設定VMの`niwa`になる。
//! 設定VMの`niwa.*`・`console.*`・タイマーは、[`Engine::set_host`]でつないだ問い合わせ先へ
//! `(番号, 名前, 引数の配列)`で渡す。問い合わせ先は即答するか、[`HostReply::Pending`]を返して
//! 後から[`Engine::settle`]で答える。

mod engine;
mod marshal;
mod modules;
#[cfg(test)]
mod tests;
mod watch;

use std::path::{Path, PathBuf};

pub use engine::{Engine, HostFn, HostReply, Limits, Loaded, Outcome};
pub use watch::Snapshot;

/// パッケージ版で`@niwaterm/config`のソースを置くディレクトリ名
const PACKAGE_DIR: &str = "niwaterm-config";

/// 設定ファイルの`@niwaterm/config`として読ませるファイル。設定が受け取るAPIを、動いているアプリと
/// 同じ版に揃えるため、ユーザーのnode_modulesではなくアプリが持つソースを読ませる。
/// パッケージ版は実行ファイルの隣（macOSは.appのResources）、開発中はリポジトリのpackages/configを見る
pub fn package_entry() -> Option<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
    {
        #[cfg(target_os = "macos")]
        dirs.push(dir.join("../Resources").join(PACKAGE_DIR));
        dirs.push(dir.join(PACKAGE_DIR));
    }
    #[cfg(debug_assertions)]
    dirs.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("../config/src"));
    dirs.into_iter()
        .map(|dir| dir.join("index.ts"))
        .find(|p| p.is_file())
}

impl HostReply {
    /// 問い合わせ先の答え`{ value }`・`{ pending: true }`・`{ error }`を読む
    pub fn from_json(answer: &serde_json::Value) -> Self {
        if let Some(e) = answer.get("error") {
            return Self::Error(e.as_str().map_or_else(|| e.to_string(), str::to_owned));
        }
        if answer
            .get("pending")
            .is_some_and(|p| p.as_bool() == Some(true))
        {
            return Self::Pending;
        }
        Self::Value(
            answer
                .get("value")
                .cloned()
                .unwrap_or(serde_json::Value::Null),
        )
    }
}

impl Outcome {
    /// `{ done }`・`{ error }`・`{ resolved }`・`{ rejected }`・`{ pending: task }`
    /// （packages/core/config-vm.tsが読む形）
    pub fn to_json(self) -> serde_json::Value {
        use serde_json::json;
        match self {
            Self::Done(v) => json!({ "done": v }),
            Self::Failed(e) => json!({ "error": e }),
            Self::Resolved(v) => json!({ "resolved": v }),
            Self::Rejected(e) => json!({ "rejected": e }),
            Self::Pending(task) => json!({ "pending": task }),
        }
    }
}
