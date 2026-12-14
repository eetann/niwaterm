//! ユーザーが書く設定ファイル（niwaterm.config.ts）を評価する、設定専用のQuickJS。
//! アプリのVMはrelease版で`eval`・`Function`が使えないため、Rust拡張の中に別のRuntimeを立て、
//! TypeScriptはoxcで変換しながらモジュールローダーで読む。
//!
//! 値はJSONで受け渡し、設定VMの関数は`{"$fn": id}`の目印で表す。アプリ側はそれを[`ConfigVm::call`]で呼ぶ。
//! 引数の`{"$niwa": true}`は設定VMの`niwa`になる。
//! 設定VMの`niwa.*`・`console.*`・タイマーは、アプリ側の`host`へ`(番号, 名前, 引数の配列)`で問い合わせる。
//! `host`は`{ value }`で即答するか、`{ pending: true }`を返して後から[`ConfigVm::settle`]で答える。

mod engine;
mod marshal;
mod modules;
#[cfg(test)]
mod tests;
mod watcher;

use std::path::PathBuf;

use nsh_core::{JsonValue, prelude::*};
use serde_json::json;

pub use engine::{Engine, HostReply, Limits, Loaded, Outcome};
pub use watcher::ConfigWatcher;

/// パッケージ版で`@niwaterm/config`のソースを置くディレクトリ名
const PACKAGE_DIR: &str = "niwaterm-config";

/// 設定ファイルの`@niwaterm/config`として読ませるファイル。設定が受け取るAPIを、動いているアプリと
/// 同じ版に揃えるため、ユーザーのnode_modulesではなくアプリが持つソースを読ませる。
/// パッケージ版は実行ファイルの隣（macOSは.appのResources）、開発中はリポジトリのpackages/configを見る
pub fn config_package_entry() -> Option<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(std::path::Path::to_path_buf))
    {
        #[cfg(target_os = "macos")]
        dirs.push(dir.join("../Resources").join(PACKAGE_DIR));
        dirs.push(dir.join(PACKAGE_DIR));
    }
    #[cfg(debug_assertions)]
    dirs.push(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../packages/config/src"),
    );
    dirs.into_iter()
        .map(|dir| dir.join("index.ts"))
        .find(|p| p.is_file())
}

/// アプリ側の`host`の答えを読む
fn host_reply(answer: Result<JsonValue, String>) -> HostReply {
    let answer = match answer {
        Ok(a) => a,
        Err(e) => return HostReply::Error(e),
    };
    if let Some(e) = answer.get("error") {
        return HostReply::Error(e.as_str().map_or_else(|| e.to_string(), str::to_owned));
    }
    if answer
        .get("pending")
        .is_some_and(|p| p.as_bool() == Some(true))
    {
        return HostReply::Pending;
    }
    HostReply::Value(answer.get("value").cloned().unwrap_or(JsonValue::Null))
}

fn outcome_json(outcome: Outcome) -> JsonValue {
    match outcome {
        Outcome::Done(v) => json!({ "done": v }),
        Outcome::Failed(e) => json!({ "error": e }),
        Outcome::Resolved(v) => json!({ "resolved": v }),
        Outcome::Rejected(e) => json!({ "rejected": e }),
        Outcome::Pending(task) => json!({ "pending": task }),
    }
}

/// 設定ファイルを評価する専用のJavaScript環境。
#[class]
pub struct ConfigVm {
    engine: Engine,
    entry: PathBuf,
    host: Callback<(f64, String, JsonValue), JsonValue>,
}

impl ConfigVm {
    /// `host`をつないで`f`を動かす。`host`は同期の呼び出しの中でしか呼べないため、終わったら外す
    fn with_host<T>(&mut self, f: impl FnOnce(&mut Engine) -> T) -> T {
        let host = self.host.clone();
        self.engine.set_host(Some(Box::new(move |id, method, args| {
            host_reply(host.call((id as f64, method.to_owned(), args)))
        })));
        let out = f(&mut self.engine);
        self.engine.set_host(None);
        out
    }
}

#[class]
impl ConfigVm {
    /// `entry`（niwaterm.config.ts）を読むVM。`packageEntry`は`@niwaterm/config`として読ませるファイル、
    /// `host`は設定VMからの問い合わせ`(id, method, args)`に`{ value }`・`{ pending: true }`・`{ error }`で答える。
    pub fn new(
        entry: String,
        package_entry: String,
        #[args(id, method, args)] host: Callback<(f64, String, JsonValue), JsonValue>,
    ) -> Self {
        // 相対パスはアプリのカレントディレクトリ基準にする。シンボリックリンクはたどらない
        // （リンクの置き場所を基準に相対importを解決するため）
        let absolute = |p: String| std::path::absolute(&p).unwrap_or_else(|_| PathBuf::from(p));
        Self {
            engine: Engine::new(absolute(package_entry), Limits::default()),
            entry: absolute(entry),
            host,
        }
    }

    /// 設定ファイルを評価し直す。`{ config, files }`か`{ error }`。読めた設定は`commit`するまで使われず、
    /// それまで（と、読めなかったとき）は前に読めた設定の関数を呼べる。
    pub fn load(&mut self) -> JsonValue {
        let entry = self.entry.clone();
        match self.with_host(|engine| engine.stage(&entry)) {
            Ok(Loaded { config, files }) => json!({
                "config": config,
                "files": files.iter().map(|f| f.to_string_lossy()).collect::<Vec<_>>(),
            }),
            Err(e) => json!({ "error": e }),
        }
    }

    /// `load`で読んだ設定へ切り替える。前の設定の関数はもう呼べないが、待っている呼び出しは`settle`で最後まで進む。
    pub fn commit(&mut self) {
        self.engine.commit();
    }

    /// `load`で読んだ設定を捨て、前の設定を使い続ける。
    pub fn discard(&mut self) {
        self.engine.discard();
    }

    /// 設定の関数`{ $fn: id }`を`args`で呼ぶ。`{ done }`・`{ error }`（例外）・`{ pending: task }`、
    /// Promiseがその場で決着したら`{ resolved }`・`{ rejected }`。
    pub fn call(&mut self, id: f64, args: JsonValue) -> JsonValue {
        outcome_json(self.with_host(|engine| engine.call(id as u64, &args)))
    }

    /// `host`が`pending`で返した問い合わせ`request`に答える。決着した呼び出し`[{ task, done | error }]`。
    pub fn settle(&mut self, request: f64, ok: bool, value: JsonValue) -> JsonValue {
        let result = if ok {
            Ok(value)
        } else {
            Err(value
                .as_str()
                .map_or_else(|| value.to_string(), str::to_owned))
        };
        let finished = self.with_host(|engine| engine.settle(request as u64, result));
        JsonValue::Array(
            finished
                .into_iter()
                .map(|(task, outcome)| {
                    let mut v = outcome_json(outcome);
                    v["task"] = json!(task);
                    v
                })
                .collect(),
        )
    }

    /// もう呼ばない関数`{ $fn: id }`を手放す。
    pub fn release(&mut self, id: f64) {
        self.engine.release(id as u64);
    }
}
