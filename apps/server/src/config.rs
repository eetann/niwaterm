//! 設定ファイルを評価する設定VM（packages/config-vm）を、サーバーのJSへ宿主関数で渡す。
//! JS側（js/config.ts）はこれをGUIのRust拡張の`ConfigVm`と同じ形に包み、packages/core/config-vm.tsへ渡す。
//!
//! 値はJSONの文字列で受け渡す。設定の関数が`niwa.*`を呼ぶと、設定VMは呼び出しの最中に
//! `configOpen`で渡されたJSの関数へ問い合わせる。設定の関数は`niwa.*`の答えを同期で受け取ることがあるため、
//! 後回しにせず、その場でサーバーのJSを呼び直す。

use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    path::{Path, PathBuf},
    rc::Rc,
};

use niwaterm_config_vm::{Engine, HostReply, Limits, Loaded};
use rquickjs::{CatchResultExt, Ctx, Exception, Function, Object, Persistent};
use serde_json::{Value as Json, json};

struct Vm {
    engine: Engine,
    entry: PathBuf,
    /// 設定VMからの問い合わせ`(id, method, argsのJSON)`に答えのJSONで答えるJSの関数
    answer: Persistent<Function<'static>>,
}

/// 開いている設定VM。JSの宿主関数とJsHostで共有する
#[derive(Clone, Default)]
pub struct ConfigVms {
    vms: Rc<RefCell<HashMap<u64, Vm>>>,
    next: Rc<Cell<u64>>,
}

impl ConfigVms {
    /// すべて閉じる。`Persistent`を残したままRuntimeを捨てるとQuickJSが落ちるため、JsHostが捨てる前に呼ぶ
    pub fn clear(&self) {
        self.vms.borrow_mut().clear();
    }

    /// `handle`の設定VMで`f`を動かす。設定VMからの問い合わせは`answer`へその場で渡す
    fn with<'js, T>(
        &self,
        ctx: &Ctx<'js>,
        handle: f64,
        f: impl FnOnce(&mut Vm) -> T,
    ) -> rquickjs::Result<T> {
        // 問い合わせに答えるJSの中から同じ設定VMを触ると、借用が重なる
        let Ok(mut vms) = self.vms.try_borrow_mut() else {
            return Err(Exception::throw_message(
                ctx,
                "the config VM cannot be used while it is asking the server",
            ));
        };
        let Some(vm) = vms.get_mut(&(handle as u64)) else {
            return Err(Exception::throw_message(ctx, "the config VM is closed"));
        };
        let answer = vm.answer.clone().restore(ctx)?;
        // SAFETY: `answer`はこの関数の中でしか使わない。設定VMへ渡した問い合わせ先は、返る前に
        // `set_host(None)`で捨てるので、`'js`より長く生きない
        let answer: Function<'static> = unsafe { std::mem::transmute(answer) };
        vm.engine.set_host(Some(Box::new(move |id, method, args| {
            let reply = answer
                .call::<_, String>((id as f64, method.to_owned(), args.to_string()))
                .catch(answer.ctx());
            match reply {
                Ok(text) => serde_json::from_str(&text)
                    .map(|v| HostReply::from_json(&v))
                    .unwrap_or_else(|e| {
                        HostReply::Error(format!("bad answer from the server: {e}"))
                    }),
                Err(e) => HostReply::Error(e.to_string()),
            }
        })));
        let out = f(vm);
        vm.engine.set_host(None);
        Ok(out)
    }
}

fn parse(text: &str) -> Json {
    serde_json::from_str(text).unwrap_or(Json::Null)
}

/// 相対パスはサーバーのカレントディレクトリ基準にする。シンボリックリンクはたどらない
/// （リンクの置き場所を基準に相対importを解決するため）
fn absolute(path: &str) -> PathBuf {
    std::path::absolute(path).unwrap_or_else(|_| PathBuf::from(path))
}

/// ファイルごとの`[更新時刻のミリ秒, 大きさ]`（無ければnull）。前と違えば、どれかが変わった・消えた・現れた
fn stat_files(paths: &[String]) -> Json {
    Json::Array(
        paths
            .iter()
            .map(|p| {
                // metadataはシンボリックリンクをたどるため、リンク先の書き換えも拾う
                let stat = std::fs::metadata(Path::new(p)).ok().and_then(|m| {
                    let modified = m
                        .modified()
                        .ok()?
                        .duration_since(std::time::UNIX_EPOCH)
                        .ok()?;
                    Some(json!([modified.as_nanos().to_string(), m.len()]))
                });
                stat.unwrap_or(Json::Null)
            })
            .collect(),
    )
}

/// `__host`へ設定VMの宿主関数を置く（js/host.d.tsの`configOpen`など）
pub fn install<'js>(ctx: &Ctx<'js>, host: &Object<'js>, vms: &ConfigVms) -> rquickjs::Result<()> {
    let v = vms.clone();
    host.set(
        "configOpen",
        Function::new(
            ctx.clone(),
            move |ctx: Ctx<'js>, entry: String, package_entry: String, answer: Function<'js>| {
                let id = v.next.get() + 1;
                v.next.set(id);
                let vm = Vm {
                    engine: Engine::new(absolute(&package_entry), Limits::default()),
                    entry: absolute(&entry),
                    answer: Persistent::save(&ctx, answer),
                };
                v.vms.borrow_mut().insert(id, vm);
                id as f64
            },
        )?,
    )?;
    let v = vms.clone();
    host.set(
        "configLoad",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, handle: f64| {
            v.with(&ctx, handle, |vm| {
                let entry = vm.entry.clone();
                match vm.engine.stage(&entry) {
                    Ok(Loaded { config, files }) => json!({
                        "config": config,
                        "files": files.iter().map(|f| f.to_string_lossy()).collect::<Vec<_>>(),
                    }),
                    Err(e) => json!({ "error": e }),
                }
                .to_string()
            })
        })?,
    )?;
    let v = vms.clone();
    host.set(
        "configCommit",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, handle: f64| {
            v.with(&ctx, handle, |vm| vm.engine.commit())
        })?,
    )?;
    let v = vms.clone();
    host.set(
        "configDiscard",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, handle: f64| {
            v.with(&ctx, handle, |vm| vm.engine.discard())
        })?,
    )?;
    let v = vms.clone();
    host.set(
        "configCall",
        Function::new(
            ctx.clone(),
            move |ctx: Ctx<'js>, handle: f64, id: f64, args: String| {
                v.with(&ctx, handle, |vm| {
                    vm.engine
                        .call(id as u64, &parse(&args))
                        .to_json()
                        .to_string()
                })
            },
        )?,
    )?;
    let v = vms.clone();
    host.set(
        "configSettle",
        Function::new(
            ctx.clone(),
            move |ctx: Ctx<'js>, handle: f64, request: f64, ok: bool, value: String| {
                let value = parse(&value);
                let result = if ok {
                    Ok(value)
                } else {
                    Err(value
                        .as_str()
                        .map_or_else(|| value.to_string(), str::to_owned))
                };
                v.with(&ctx, handle, |vm| {
                    let finished = vm.engine.settle(request as u64, result);
                    Json::Array(
                        finished
                            .into_iter()
                            .map(|(task, outcome)| {
                                let mut v = outcome.to_json();
                                v["task"] = json!(task);
                                v
                            })
                            .collect(),
                    )
                    .to_string()
                })
            },
        )?,
    )?;
    let v = vms.clone();
    host.set(
        "configRelease",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, handle: f64, id: f64| {
            v.with(&ctx, handle, |vm| vm.engine.release(id as u64))
        })?,
    )?;
    let v = vms.clone();
    host.set(
        "configDispose",
        Function::new(ctx.clone(), move |handle: f64| {
            // 問い合わせに答えている最中なら、閉じるのは呼び出しが返った後の次の機会に任せる
            if let Ok(mut vms) = v.vms.try_borrow_mut() {
                vms.remove(&(handle as u64));
            }
        })?,
    )?;
    host.set(
        "statFiles",
        Function::new(ctx.clone(), |paths: Vec<String>| {
            stat_files(&paths).to_string()
        })?,
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::js::{Command, JsHost};

    /// 設定ファイルを置いた一時ディレクトリ。捨てるときに消す
    struct Dir(std::path::PathBuf);

    impl Dir {
        fn new(name: &str, config: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "niwaterm-server-config-{name}-{}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("niwaterm.config.ts"), config).unwrap();
            Self(dir)
        }

        fn entry(&self) -> String {
            self.0
                .join("niwaterm.config.ts")
                .to_string_lossy()
                .into_owned()
        }
    }

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// `body`を動かし、`__host.send(1, …)`で送ったものを返す
    fn run(dir: &Dir, body: &str) -> Vec<String> {
        let package = niwaterm_config_vm::package_entry().expect("packages/config/src/index.ts");
        let script = format!(
            r#"
            globalThis.__niwaServer = {{
              connected() {{}}, message() {{}}, disconnected() {{}}, timer() {{}}, terminal() {{}},
            }};
            const entry = {entry:?};
            const pkg = {pkg:?};
            {body}
            "#,
            entry = dir.entry(),
            pkg = package.to_string_lossy(),
        );
        let host = JsHost::new(&script, &serde_json::json!({}), &Default::default()).unwrap();
        host.drain()
            .into_iter()
            .filter_map(|c| match c {
                Command::Send { text, .. } => Some(text),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn config_functions_ask_the_server_synchronously() {
        let dir = Dir::new(
            "sync",
            "export default { greet: (name: string) => niwa.hello(name) + '!' };\n",
        );
        let sent = run(
            &dir,
            r#"
            const h = __host.configOpen(entry, pkg, (id, method, args) =>
              JSON.stringify({ value: method + ":" + JSON.parse(args)[0] }));
            const loaded = JSON.parse(__host.configLoad(h));
            __host.configCommit(h);
            __host.send(1, __host.configCall(h, loaded.config.greet.$fn, JSON.stringify(["bob"])));
            __host.configDispose(h);
            "#,
        );
        assert_eq!(sent, vec![r#"{"done":"niwa.hello:bob!"}"#]);
    }

    #[test]
    fn using_the_same_vm_while_answering_is_an_error() {
        let dir = Dir::new("reenter", "export default { f: () => niwa.x() };\n");
        let sent = run(
            &dir,
            r#"
            let h;
            h = __host.configOpen(entry, pkg, () => __host.configLoad(h));
            const loaded = JSON.parse(__host.configLoad(h));
            __host.configCommit(h);
            __host.send(1, __host.configCall(h, loaded.config.f.$fn, "[]"));
            "#,
        );
        assert_eq!(sent.len(), 1);
        assert!(sent[0].contains("cannot be used while"), "{}", sent[0]);
    }

    #[test]
    fn closed_vm_throws() {
        let dir = Dir::new("closed", "export default {};\n");
        let sent = run(
            &dir,
            r#"
            const h = __host.configOpen(entry, pkg, () => "{}");
            __host.configDispose(h);
            try { __host.configLoad(h); } catch (e) { __host.send(1, String(e.message)); }
            "#,
        );
        assert_eq!(sent, vec!["the config VM is closed"]);
    }

    #[test]
    fn stat_files_changes_when_a_file_appears() {
        let dir = Dir::new("stat", "export default {};\n");
        let other = dir.0.join("other.ts").to_string_lossy().into_owned();
        let paths = vec![dir.entry(), other.clone()];
        let before = super::stat_files(&paths);
        assert!(before[0].is_array());
        assert!(before[1].is_null());
        std::fs::write(&other, "x").unwrap();
        assert_ne!(super::stat_files(&paths), before);
    }
}
