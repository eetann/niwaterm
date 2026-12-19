//! 設定ファイル専用のQuickJS。アプリのVMとは別のRuntimeで評価し、値はJSONで受け渡す。

use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    path::{Path, PathBuf},
    rc::Rc,
    time::{Duration, Instant},
};

use rquickjs::{
    CatchResultExt, Context, Ctx, Function, Module, Object, Persistent, Promise, Runtime, Value,
    function::Rest, promise::PromiseState,
};
use serde_json::Value as Json;

use crate::{
    marshal::{Functions, from_json, to_json},
    modules::{ConfigLoader, ConfigResolver, module_name},
};

const PRELUDE: &str = include_str!("prelude.js");

/// 設定VMの上限。超えると評価中の処理を例外で止める
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub memory: usize,
    /// 設定ファイルの読み込み（トップレベルの評価）にかけてよい時間
    pub load: Duration,
    /// 関数の呼び出し1回（と、待っていた結果が届いてからの続き）にかけてよい時間
    pub call: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            memory: 64 * 1024 * 1024,
            load: Duration::from_secs(3),
            call: Duration::from_secs(1),
        }
    }
}

/// アプリ側の答え
#[derive(Debug, Clone, PartialEq)]
pub enum HostReply {
    Value(Json),
    /// 後で[`Engine::settle`]に同じ番号で答える
    Pending,
    Error(String),
}

/// 設定VMからアプリ側への問い合わせ（番号, 名前, 引数の配列）を受ける
pub type HostFn = Box<dyn FnMut(u64, &str, Json) -> HostReply>;

/// 関数を呼んだ結果
#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    /// 値を返した
    Done(Json),
    /// 例外を投げた
    Failed(String),
    /// Promiseを返し、その場で解決した。呼び出し側へはPromiseのまま渡す
    /// （async関数の失敗を同期の例外に変えると、呼び出し側の`.catch`に届かないため）
    Resolved(Json),
    /// Promiseを返し、その場で失敗した
    Rejected(String),
    /// アプリ側の答えを待っている。決着は[`Engine::settle`]が番号で返す
    Pending(u64),
}

/// 読み込めた設定
#[derive(Debug)]
pub struct Loaded {
    /// 設定ファイルのdefault export（無ければモジュール全体）。関数は`{"$fn": id}`
    pub config: Json,
    /// 読んだファイル。ホットリロードで監視する
    pub files: Vec<PathBuf>,
}

/// Runtimeと、それにぶら下がるものの間で共有する状態
#[derive(Default)]
struct Shared {
    host: RefCell<Option<HostFn>>,
    deadline: Cell<Option<Instant>>,
    next_request: Cell<u64>,
    /// 持ち時間を超えて処理を止めたか
    interrupted: Cell<bool>,
}

impl Shared {
    /// QuickJSの割り込みの判定。止めたことを覚えておく（止めた例外はJSから捕まえられず、
    /// async関数のPromiseは決着しないまま残るため、呼び出し側が時間切れと判断するのに使う）
    fn interrupt(&self) -> bool {
        let over = self.deadline.get().is_some_and(|d| Instant::now() >= d);
        if over {
            self.interrupted.set(true);
        }
        over
    }

    fn begin(&self, budget: Duration) {
        self.interrupted.set(false);
        self.deadline.set(Some(Instant::now() + budget));
    }

    /// 持ち時間の計測を終え、途中で止めたかを返す
    fn end(&self) -> bool {
        self.deadline.set(None);
        self.interrupted.take()
    }
}

fn timed_out(budget: Duration) -> String {
    format!(
        "設定の処理が{}ms以内に終わらなかったため止めました（無限ループや重い処理がないか確認してください）",
        budget.as_millis()
    )
}

/// 読み込みに成功した設定1つぶんのRuntime
struct Vm {
    functions: Rc<Functions>,
    tasks: RefCell<HashMap<u64, Persistent<Promise<'static>>>>,
    ctx: Context,
    // ctxより後に捨てる（フィールドは宣言順に捨てられる）
    _rt: Runtime,
}

impl Drop for Vm {
    fn drop(&mut self) {
        // Persistentを残したままRuntimeを捨てるとQuickJSが落ちるため、先に手放す
        self.functions.clear();
        self.tasks.borrow_mut().clear();
    }
}

pub struct Engine {
    vm: Option<Vm>,
    /// 読み込んで、まだ確定していない設定（`Some(None)`は「設定ファイルが無い」）
    staged: Option<Option<Vm>>,
    /// 読み直しで切り替えたが、待っている呼び出しが残る前の設定。続き（`await`の後）を最後まで走らせるため、
    /// 待ちが無くなるまで持っておく
    retired: Vec<Vm>,
    /// 設定の関数に振る番号。作り直した設定VMどうしで共有する
    next_function: Rc<Cell<u64>>,
    shared: Rc<Shared>,
    package_entry: PathBuf,
    limits: Limits,
    next_task: u64,
}

/// 例外を、設定を書いた人が読める文にする
fn caught<T>(ctx: &Ctx<'_>, r: rquickjs::Result<T>) -> Result<T, String> {
    r.catch(ctx).map_err(|e| e.to_string())
}

/// 待ち行列のジョブ（Promiseの続き）を出し切る
fn run_jobs(ctx: &Ctx<'_>) {
    while ctx.execute_pending_job() {}
}

enum Settled<'js> {
    Done(Value<'js>),
    Failed(String),
    Pending,
}

/// ジョブを出し切ってから、`promise`の決着を見る
fn settle_promise<'js>(ctx: &Ctx<'js>, promise: &Promise<'js>) -> Settled<'js> {
    run_jobs(ctx);
    match promise.state() {
        PromiseState::Pending => Settled::Pending,
        PromiseState::Resolved | PromiseState::Rejected => {
            match caught(
                ctx,
                promise
                    .result::<Value>()
                    .unwrap_or(Err(rquickjs::Error::Unknown)),
            ) {
                Ok(v) => Settled::Done(v),
                Err(e) => Settled::Failed(e),
            }
        }
    }
}

fn platform() -> &'static str {
    if cfg!(windows) {
        "win32"
    } else if cfg!(target_os = "macos") {
        "darwin"
    } else {
        "linux"
    }
}

fn arch() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        other => other,
    }
}

/// Bunで評価していた頃の設定がよく使う`process`の一部
fn install_process(ctx: &Ctx<'_>) -> rquickjs::Result<()> {
    let process = Object::new(ctx.clone())?;
    process.set("platform", platform())?;
    process.set("arch", arch())?;
    let env = Object::new(ctx.clone())?;
    for (k, v) in std::env::vars_os() {
        if let (Some(k), Some(v)) = (k.to_str(), v.to_str()) {
            env.set(k, v)?;
        }
    }
    process.set("env", env)?;
    process.set(
        "cwd",
        Function::new(ctx.clone(), || {
            std::env::current_dir()
                .map(|d| d.to_string_lossy().into_owned())
                .unwrap_or_default()
        })?,
    )?;
    ctx.globals().set("process", process)
}

/// `__host`（prelude.jsが使うアプリ側への問い合わせ口）を置く
fn install_host<'js>(
    ctx: &Ctx<'js>,
    shared: &Rc<Shared>,
    functions: &Rc<Functions>,
) -> rquickjs::Result<()> {
    let shared = shared.clone();
    let functions = functions.clone();
    let host = Function::new(
        ctx.clone(),
        move |ctx: Ctx<'js>, method: String, args: Value<'js>| -> rquickjs::Result<Object<'js>> {
            let reply = Object::new(ctx.clone())?;
            let args = match to_json(&ctx, &functions, args) {
                Ok(a) => a,
                Err(e) => {
                    reply.set("error", e)?;
                    return Ok(reply);
                }
            };
            let id = shared.next_request.get() + 1;
            shared.next_request.set(id);
            // アプリ側で待つ時間は、設定VMの持ち時間に数えない
            let paused = shared.deadline.take();
            let started = Instant::now();
            let answer = match shared.host.borrow_mut().as_mut() {
                Some(host) => host(id, &method, args),
                None => HostReply::Error(format!("{method}はここでは使えません")),
            };
            shared.deadline.set(paused.map(|d| d + started.elapsed()));
            match answer {
                HostReply::Value(v) => reply.set("value", from_json(&ctx, &functions, &v)?)?,
                HostReply::Pending => reply.set("pending", id as f64)?,
                HostReply::Error(e) => reply.set("error", e)?,
            }
            Ok(reply)
        },
    )?;
    ctx.globals().set("__host", host)
}

impl Engine {
    /// `package_entry`は`@niwaterm/config`として読ませるファイル（アプリが持つ版）
    pub fn new(package_entry: PathBuf, limits: Limits) -> Self {
        Self {
            vm: None,
            staged: None,
            retired: Vec::new(),
            next_function: Rc::default(),
            shared: Rc::default(),
            package_entry,
            limits,
            next_task: 0,
        }
    }

    pub fn set_host(&mut self, host: Option<HostFn>) {
        *self.shared.host.borrow_mut() = host;
    }

    fn new_vm(&self, files: &Rc<RefCell<Vec<PathBuf>>>) -> Result<Vm, String> {
        let rt = Runtime::new().map_err(|e| e.to_string())?;
        rt.set_memory_limit(self.limits.memory);
        // アプリのスレッドのスタックで動くため、QuickJSの既定（1MiB）より小さく抑える
        rt.set_max_stack_size(256 * 1024);
        let shared = self.shared.clone();
        rt.set_interrupt_handler(Some(Box::new(move || shared.interrupt())));
        rt.set_loader(
            ConfigResolver {
                package_entry: self.package_entry.clone(),
            },
            ConfigLoader {
                files: files.clone(),
            },
        );
        let ctx = Context::full(&rt).map_err(|e| e.to_string())?;
        let functions = Rc::new(Functions::new(self.next_function.clone()));
        ctx.with(|ctx| -> Result<(), String> {
            caught(&ctx, install_process(&ctx))?;
            caught(&ctx, install_host(&ctx, &self.shared, &functions))?;
            caught(&ctx, ctx.eval::<(), _>(PRELUDE))
        })?;
        Ok(Vm {
            functions,
            tasks: RefCell::default(),
            ctx,
            _rt: rt,
        })
    }

    /// 設定ファイルを新しいRuntimeで評価し直し、すぐ確定する（[`Engine::stage`]＋[`Engine::commit`]）
    #[cfg(test)]
    pub fn load(&mut self, entry: &Path) -> Result<Loaded, String> {
        let loaded = self.stage(entry)?;
        self.commit();
        Ok(loaded)
    }

    /// [`Engine::stage`]で読んだ設定へ切り替える。前の設定の関数はもう呼べないが、
    /// 待っている呼び出しは[`Engine::settle`]で最後まで進められる
    pub fn commit(&mut self) {
        if let Some(staged) = self.staged.take()
            && let Some(old) = std::mem::replace(&mut self.vm, staged)
            && !old.tasks.borrow().is_empty()
        {
            self.retired.push(old);
        }
    }

    /// [`Engine::stage`]で読んだ設定を捨て、前の設定を使い続ける
    pub fn discard(&mut self) {
        self.staged = None;
    }

    /// 設定ファイルを新しいRuntimeで評価する。確定（[`Engine::commit`]）するまでは前の設定のまま。
    /// 失敗したら前に読めた設定をそのまま残す。
    /// 設定ファイルが無いのは誤りではなく「設定なし」（`null`）で、確定すると前の設定も捨てる
    pub fn stage(&mut self, entry: &Path) -> Result<Loaded, String> {
        self.staged = None;
        if !entry.exists() {
            self.staged = Some(None);
            return Ok(Loaded {
                config: Json::Null,
                files: Vec::new(),
            });
        }
        let files = Rc::default();
        let vm = self.new_vm(&files)?;
        self.shared.begin(self.limits.load);
        let result = vm.ctx.with(|ctx| -> Result<Json, String> {
            anchor_stack(&ctx);
            let promise = caught(&ctx, Module::import(&ctx, module_name(entry)))?;
            let namespace = match settle_promise(&ctx, &promise) {
                Settled::Done(v) => v,
                Settled::Failed(e) => return Err(e),
                Settled::Pending => {
                    return Err(
                        "設定ファイルの読み込みが終わりません（トップレベルでniwaの非同期APIを待っていませんか）"
                            .to_owned(),
                    );
                }
            };
            let namespace = namespace
                .into_object()
                .ok_or_else(|| "設定ファイルがモジュールになっていません".to_owned())?;
            let default: Value = caught(&ctx, namespace.get("default"))?;
            let config = if default.is_undefined() {
                namespace.into_value()
            } else {
                default
            };
            to_json(&ctx, &vm.functions, config)
        });
        if self.shared.end() {
            return Err(timed_out(self.limits.load));
        }
        let config = result?;
        self.staged = Some(Some(vm));
        Ok(Loaded {
            config,
            files: files.take(),
        })
    }

    /// `{"$fn": id}`の関数を`args`（配列なら展開、それ以外は1つの引数）で呼ぶ
    pub fn call(&mut self, id: u64, args: &Json) -> Outcome {
        let Some(vm) = &self.vm else {
            return Outcome::Failed("設定が読み込まれていません".to_owned());
        };
        self.shared.begin(self.limits.call);
        let next_task = self.next_task + 1;
        let (outcome, pending) = vm.ctx.with(|ctx| {
            anchor_stack(&ctx);
            let Some(f) = vm.functions.get(&ctx, id) else {
                return (
                    Outcome::Failed("この関数は古い設定のもので、もう呼べません".to_owned()),
                    None,
                );
            };
            let args = match args {
                Json::Array(items) => items
                    .iter()
                    .map(|a| from_json(&ctx, &vm.functions, a))
                    .collect::<rquickjs::Result<Vec<_>>>(),
                other => from_json(&ctx, &vm.functions, other).map(|v| vec![v]),
            };
            let result =
                caught(&ctx, args).and_then(|args| caught(&ctx, f.call::<_, Value>((Rest(args),))));
            let value = match result {
                Ok(v) => v,
                Err(e) => return (Outcome::Failed(e), None),
            };
            let Some(promise) = value.as_promise().cloned() else {
                run_jobs(&ctx);
                return (finish(&ctx, &vm.functions, value), None);
            };
            match settle_promise(&ctx, &promise) {
                Settled::Done(v) => match finish(&ctx, &vm.functions, v) {
                    Outcome::Done(v) => (Outcome::Resolved(v), None),
                    other => (other, None),
                },
                Settled::Failed(e) => (Outcome::Rejected(e), None),
                Settled::Pending => (
                    Outcome::Pending(next_task),
                    Some(Persistent::save(&ctx, promise)),
                ),
            }
        });
        if self.shared.end() {
            match outcome {
                Outcome::Done(_) | Outcome::Resolved(_) => {}
                Outcome::Pending(_) | Outcome::Rejected(_) => {
                    return Outcome::Rejected(timed_out(self.limits.call));
                }
                Outcome::Failed(_) => return Outcome::Failed(timed_out(self.limits.call)),
            }
        }
        if let Some(promise) = pending {
            self.next_task = next_task;
            vm.tasks.borrow_mut().insert(next_task, promise);
        }
        outcome
    }

    /// アプリ側が問い合わせ`request`に答える。続きを進め、決着した呼び出しを返す
    pub fn settle(&mut self, request: u64, result: Result<Json, String>) -> Vec<(u64, Outcome)> {
        if self.vm.is_none() && self.retired.is_empty() {
            return Vec::new();
        }
        self.shared.begin(self.limits.call);
        // 問い合わせの番号はどの設定VMでも重ならず、持ち主以外の`__settle`は何もしないので、全部へ渡す
        let mut finished: Vec<(u64, Outcome)> = self
            .vm
            .iter()
            .chain(&self.retired)
            .flat_map(|vm| settle_in(vm, request, &result))
            .collect();
        finished.sort_by_key(|(task, _)| *task);
        self.retired.retain(|vm| !vm.tasks.borrow().is_empty());
        if self.shared.end() {
            for (_, outcome) in &mut finished {
                if matches!(outcome, Outcome::Failed(_)) {
                    *outcome = Outcome::Failed(timed_out(self.limits.call));
                }
            }
        }
        finished
    }

    /// 結果で受け取った関数（`{"$fn": id}`）を、もう呼ばないので手放す
    pub fn release(&mut self, id: u64) {
        for vm in self.vm.iter().chain(&self.retired) {
            vm.functions.release(id);
        }
    }
}

/// 設定VMへ入るたびに、スタックの上限をこの位置から数え直す。QuickJSは上限を実行時を作った位置から数え、
/// rquickjsは（`parallel`を使わない限り）入るたびに数え直さない。アプリ側のJSの深い所から呼ばれると
/// （サーバーの`ipc.request`を経た呼び出しなど）、入った時点で既に上限を越えて`Maximum call stack size exceeded`になる
fn anchor_stack(ctx: &Ctx<'_>) {
    // SAFETY: ctxは生きている設定VMの文脈で、その実行時を同じスレッドで使っている間に呼ぶ
    unsafe {
        rquickjs::qjs::JS_UpdateStackTop(rquickjs::qjs::JS_GetRuntime(ctx.as_raw().as_ptr()));
    }
}

/// `vm`の中で問い合わせ`request`を決着させ、続きを進めて、決着した呼び出しを返す
fn settle_in(vm: &Vm, request: u64, result: &Result<Json, String>) -> Vec<(u64, Outcome)> {
    vm.ctx.with(|ctx| {
        anchor_stack(&ctx);
        let settle: rquickjs::Result<Function> = ctx.globals().get("__settle");
        if let Ok(settle) = settle {
            let (ok, value) = match result {
                Ok(v) => (true, from_json(&ctx, &vm.functions, v)),
                Err(e) => (
                    false,
                    rquickjs::String::from_str(ctx.clone(), e).map(|s| s.into_value()),
                ),
            };
            if let Ok(value) = value {
                let _ = caught(&ctx, settle.call::<_, ()>((request as f64, ok, value)));
            }
        }
        run_jobs(&ctx);
        let mut finished = Vec::new();
        let mut tasks = vm.tasks.borrow_mut();
        let ids: Vec<u64> = tasks.keys().copied().collect();
        for task in ids {
            let Ok(promise) = tasks[&task].clone().restore(&ctx) else {
                tasks.remove(&task);
                continue;
            };
            let outcome = match settle_promise(&ctx, &promise) {
                Settled::Pending => continue,
                Settled::Done(v) => finish(&ctx, &vm.functions, v),
                Settled::Failed(e) => Outcome::Failed(e),
            };
            tasks.remove(&task);
            finished.push((task, outcome));
        }
        finished
    })
}

fn finish<'js>(ctx: &Ctx<'js>, functions: &Rc<Functions>, value: Value<'js>) -> Outcome {
    match to_json(ctx, functions, value) {
        Ok(v) => Outcome::Done(v),
        Err(e) => Outcome::Failed(e),
    }
}
