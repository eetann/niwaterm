//! 試作4: ユーザーが書くniwaterm.config.tsを、アプリ本体とは別のQuickJSで評価する。
//! nshのアプリ用VMはrelease版で`eval`・`Function`が使えない（ハードニング）ため、
//! Rust拡張の中に設定専用のRuntimeを立て、TSはoxcで変換しながらモジュールローダーで読む。

use std::{
    path::{Path, PathBuf},
    time::Instant,
};

use nsh_core::prelude::*;
use oxc::{
    allocator::Allocator, codegen::Codegen, parser::Parser, semantic::SemanticBuilder,
    span::SourceType, transformer::{TransformOptions, Transformer},
};
use rquickjs::{
    CatchResultExt, Context, Ctx, Function, Module, Object, Promise, Runtime, Value,
    loader::{ImportAttributes, Loader, Resolver},
    module::Declared,
};

fn transpile(path: &Path, source: &str) -> Result<String, String> {
    let allocator = Allocator::default();
    let source_type = SourceType::from_path(path).map_err(|e| format!("{e:?}"))?;
    let parsed = Parser::new(&allocator, source, source_type).parse();
    if let Some(err) = parsed.diagnostics.into_iter().next() {
        return Err(format!("{}: {}", path.display(), err));
    }
    let mut program = parsed.program;
    let scoping = SemanticBuilder::new().with_enum_eval(true).build(&program).semantic.into_scoping();
    let ret = Transformer::new(&allocator, path, &TransformOptions::default())
        .build_with_scoping(scoping, &mut program);
    if let Some(err) = ret.diagnostics.into_iter().next() {
        return Err(format!("{}: {}", path.display(), err));
    }
    Ok(Codegen::new().build(&program).code)
}

/// 相対パスと`@niwaterm/config`だけを解決する
struct ConfigResolver {
    package_entry: PathBuf,
}

fn with_extension(p: PathBuf) -> PathBuf {
    if p.is_file() {
        return p;
    }
    for ext in ["ts", "js", "mts", "mjs"] {
        let c = p.with_extension(ext);
        if c.is_file() {
            return c;
        }
    }
    let idx = p.join("index.ts");
    if idx.is_file() { idx } else { p }
}

impl Resolver for ConfigResolver {
    fn resolve<'js>(
        &mut self,
        _ctx: &Ctx<'js>,
        base: &str,
        name: &str,
        _attributes: Option<ImportAttributes<'js>>,
    ) -> rquickjs::Result<String> {
        if name == "@niwaterm/config" {
            return Ok(self.package_entry.to_string_lossy().into_owned());
        }
        if name.starts_with('.') {
            let dir = Path::new(base).parent().unwrap_or(Path::new("."));
            return Ok(with_extension(dir.join(name)).to_string_lossy().into_owned());
        }
        if Path::new(name).is_absolute() {
            return Ok(name.to_owned());
        }
        Err(rquickjs::Error::new_resolving(base, name))
    }
}

struct TsLoader;

impl Loader for TsLoader {
    fn load<'js>(
        &mut self,
        ctx: &Ctx<'js>,
        name: &str,
        _attributes: Option<ImportAttributes<'js>>,
    ) -> rquickjs::Result<Module<'js, Declared>> {
        let path = Path::new(name);
        let source = std::fs::read_to_string(path).map_err(|_| rquickjs::Error::new_loading(name))?;
        let code = transpile(path, &source)
            .map_err(|msg| rquickjs::Error::new_loading_message(name, msg))?;
        Module::declare(ctx.clone(), name, code)
    }
}

/// 設定ファイルへ渡す最小限のniwa API。実際の操作は記録するだけで、shell.runだけ本当に実行する
const PRELUDE: &str = r#"
globalThis.process = { platform: "win32", env: {} };
globalThis.__keybinds = [];
globalThis.__actions = [];
globalThis.niwa = {
  keybind(key, action, opts) {
    __keybinds.push({ key, action, description: opts?.description ?? (typeof action === "string" ? action : "function") });
  },
  unkeybind(key) {},
  popup: { open(opts) { __actions.push("popup.open " + JSON.stringify(opts)); } },
  shell: {
    async run(command, opts) {
      const r = JSON.parse(__shellRun(command, opts?.cwd ?? ""));
      __actions.push("shell.run " + command + " -> " + r.code);
      return r;
    },
  },
  notify(opts) { __actions.push("notify " + JSON.stringify(opts)); },
};
"#;

fn shell_run(command: String, cwd: String) -> String {
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", &command]).creation_flags(0x0800_0000);
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = std::process::Command::new("sh");
        c.args(["-c", &command]);
        c
    };
    if !cwd.is_empty() {
        cmd.current_dir(cwd);
    }
    match cmd.output() {
        Ok(o) => format!(
            r#"{{"code":{},"stdout":{:?}}}"#,
            o.status.code().unwrap_or(-1),
            String::from_utf8_lossy(&o.stdout).trim_end()
        ),
        Err(e) => format!(r#"{{"code":-1,"stdout":{:?}}}"#, e.to_string()),
    }
}

fn caught<T>(ctx: &Ctx<'_>, r: rquickjs::Result<T>) -> Result<T, String> {
    r.catch(ctx).map_err(|e| e.to_string())
}

/// awaitが必要なら待って値を返す
fn settle<'js>(ctx: &Ctx<'js>, v: Value<'js>) -> Result<Value<'js>, String> {
    if let Some(p) = v.as_promise() {
        let p: Promise<'js> = p.clone();
        return caught(ctx, p.finish::<Value>());
    }
    Ok(v)
}

fn json<'js>(ctx: &Ctx<'js>, v: Value<'js>) -> String {
    ctx.json_stringify(v).ok().flatten().and_then(|s| s.to_string().ok()).unwrap_or_else(|| "null".into())
}

/// A QuickJS VM of its own that evaluates a user's niwaterm.config.ts.
#[class]
pub struct ConfigVm {
    rt: Runtime,
    ctx: Context,
    entry: PathBuf,
    package_entry: PathBuf,
}

#[class]
impl ConfigVm {
    /// A VM for `entry` (niwaterm.config.ts), resolving `@niwaterm/config` to `package_entry`.
    pub fn new(entry: String, package_entry: String) -> Self {
        let rt = Runtime::new().expect("runtime");
        rt.set_memory_limit(64 * 1024 * 1024);
        let ctx = Context::full(&rt).expect("context");
        Self { rt, ctx, entry: entry.into(), package_entry: package_entry.into() }
    }

    /// Evaluates the config again (a hot reload); a JSON summary.
    pub fn load(&mut self) -> String {
        // ホットリロードはRuntimeごと作り直す。QuickJSはモジュールを名前でキャッシュするため
        self.rt = Runtime::new().expect("runtime");
        self.rt.set_memory_limit(64 * 1024 * 1024);
        self.rt.set_loader(ConfigResolver { package_entry: self.package_entry.clone() }, TsLoader);
        self.ctx = Context::full(&self.rt).expect("context");
        let entry = self.entry.to_string_lossy().replace('\\', "/");
        let started = Instant::now();
        let result: Result<String, String> = self.ctx.with(|ctx| {
            caught(&ctx, ctx.globals().set("__shellRun", Function::new(ctx.clone(), shell_run)))?;
            caught(&ctx, ctx.eval::<(), _>(PRELUDE))?;
            let wrapper = format!(
                "import cfg from {entry:?};\nglobalThis.__config = cfg;\nif (typeof cfg?.keybindings === \"function\") cfg.keybindings(globalThis.niwa);\n"
            );
            let p = caught(&ctx, Module::evaluate(ctx.clone(), "__entry__", wrapper))?;
            caught(&ctx, p.finish::<()>())?;
            let cfg: Object = caught(&ctx, ctx.globals().get("__config"))?;
            let keys: Vec<String> = cfg.keys::<String>().filter_map(Result::ok).collect();
            let binds: Value = caught(&ctx, ctx.globals().get("__keybinds"))?;
            Ok(format!(r#"{{"ok":true,"keys":{:?},"keybinds":{}}}"#, keys, json(&ctx, binds)))
        });
        let ms = started.elapsed().as_secs_f64() * 1000.0;
        match result {
            Ok(s) => format!(r#"{{"ms":{ms:.1},"result":{s}}}"#),
            Err(e) => format!(r#"{{"ms":{ms:.1},"error":{e:?}}}"#),
        }
    }

    /// Calls every status bar component's `render` with `ctx_json`; a JSON array.
    pub fn render_status_bar(&mut self, ctx_json: String) -> String {
        let started = Instant::now();
        let out: Result<String, String> = self.ctx.with(|ctx| {
            let cfg: Object = caught(&ctx, ctx.globals().get("__config"))?;
            let bar: Value = caught(&ctx, cfg.get("statusBar"))?;
            let Some(bar) = bar.as_object() else { return Ok("[]".into()) };
            let arg = caught(&ctx, ctx.json_parse(ctx_json.clone()))?;
            let niwa: Value = caught(&ctx, ctx.globals().get("niwa"))?;
            let mut parts = Vec::new();
            for section in ["left", "center", "right"] {
                let list: Value = caught(&ctx, bar.get(section))?;
                let Some(list) = list.as_array() else { continue };
                for item in list.iter::<Value>() {
                    let item = caught(&ctx, item)?;
                    let text = match item.as_object() {
                        Some(o) => match o.get::<_, Option<Function>>("render") {
                            Ok(Some(render)) => {
                                let v = caught(&ctx, render.call::<_, Value>((arg.clone(), niwa.clone())))?;
                                json(&ctx, settle(&ctx, v)?)
                            }
                            _ => json(&ctx, caught(&ctx, o.get::<_, Value>("source"))?),
                        },
                        None => json(&ctx, item),
                    };
                    parts.push(format!(r#"{{"section":"{section}","value":{text}}}"#));
                }
            }
            Ok(format!("[{}]", parts.join(",")))
        });
        let ms = started.elapsed().as_secs_f64() * 1000.0;
        match out {
            Ok(s) => format!(r#"{{"ms":{ms:.2},"parts":{s}}}"#),
            Err(e) => format!(r#"{{"ms":{ms:.2},"error":{e:?}}}"#),
        }
    }

    /// Runs the handler bound to `key`; what it did, as JSON.
    pub fn run_keybind(&mut self, key: String) -> String {
        let out: Result<String, String> = self.ctx.with(|ctx| {
            caught(&ctx, ctx.eval::<(), _>("globalThis.__actions = [];"))?;
            let code = format!(
                "(async () => {{ const b = __keybinds.find((b) => b.key === {key:?}); if (!b) return \"unbound\"; if (typeof b.action === \"function\") await b.action(); else __actions.push(\"action \" + b.action); return __actions; }})()"
            );
            let v: Value = caught(&ctx, ctx.eval(code))?;
            Ok(json(&ctx, settle(&ctx, v)?))
        });
        out.unwrap_or_else(|e| format!("{e:?}"))
    }

    /// The labels mouse.selectionMenu returns for `text`, and runs entry `run_index` (-1: none).
    pub fn selection_menu(&mut self, text: String, run_index: i32) -> String {
        let out: Result<String, String> = self.ctx.with(|ctx| {
            caught(&ctx, ctx.eval::<(), _>("globalThis.__actions = [];"))?;
            let code = format!(
                "(async () => {{ const f = __config?.mouse?.selectionMenu; if (typeof f !== \"function\") return \"none\"; const items = await f({{ text: {text:?}, cwd: \"\" }}, niwa); const i = {run_index}; if (i >= 0 && items[i]) await items[i].run(); return {{ labels: items.map((x) => x.label), actions: __actions }}; }})()"
            );
            let v: Value = caught(&ctx, ctx.eval(code))?;
            Ok(json(&ctx, settle(&ctx, v)?))
        });
        out.unwrap_or_else(|e| format!("{e:?}"))
    }
}
