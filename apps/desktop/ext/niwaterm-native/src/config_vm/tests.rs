use std::{
    cell::RefCell,
    path::{Path, PathBuf},
    rc::Rc,
    time::{Duration, Instant},
};

use serde_json::{Value as Json, json};

use super::engine::{Engine, HostReply, Limits, Outcome};

/// 本物の`@niwaterm/config`（リポジトリのpackages/config）
fn package_entry() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../packages/config/src/index.ts")
}

/// テストごとの設定ディレクトリ。捨てるときに消す
struct Dir(PathBuf);

impl Dir {
    fn new(name: &str) -> Self {
        let dir =
            std::env::temp_dir().join(format!("niwaterm-config-vm-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn write(&self, name: &str, source: &str) -> PathBuf {
        let path = self.0.join(name);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(&path, source).unwrap();
        path
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

type Calls = Rc<RefCell<Vec<(u64, String, Json)>>>;

/// 問い合わせを記録し、`answer`で答えるエンジン
fn engine_with(
    limits: Limits,
    answer: impl Fn(&str, &Json) -> HostReply + 'static,
) -> (Engine, Calls) {
    let mut engine = Engine::new(package_entry(), limits);
    let calls: Calls = Rc::default();
    let log = calls.clone();
    engine.set_host(Some(Box::new(move |id, method, args| {
        log.borrow_mut().push((id, method.to_owned(), args.clone()));
        answer(method, &args)
    })));
    (engine, calls)
}

fn engine() -> (Engine, Calls) {
    engine_with(Limits::default(), |_, _| HostReply::Value(Json::Null))
}

fn fn_id(v: &Json) -> u64 {
    v["$fn"]
        .as_u64()
        .unwrap_or_else(|| panic!("not a function: {v}"))
}

#[test]
fn loads_a_typescript_config_with_the_package_and_relative_imports() {
    let dir = Dir::new("load");
    dir.write("colors.ts", "export enum Size { Small = 12, Large = 16 }\n");
    dir.write("extra.json", r#"{ "name": "extra" }"#);
    let entry = dir.write(
        "niwaterm.config.ts",
        r#"
import { defaultAppearance, defineConfig } from "@niwaterm/config";
import { Size } from "./colors";
import extra from "./extra.json";
const scale = (n: number): number => n;
export default defineConfig({
  appearance: { ...defaultAppearance, fontSize: scale(Size.Large) },
  sidebar: { title: extra.name, platform: process.platform } as any,
});
"#,
    );
    let (mut engine, _) = engine();
    let loaded = engine.load(&entry).unwrap();
    assert_eq!(loaded.config["appearance"]["fontSize"], json!(16));
    assert_eq!(loaded.config["sidebar"]["title"], json!("extra"));
    let platform = if cfg!(windows) {
        "win32"
    } else if cfg!(target_os = "macos") {
        "darwin"
    } else {
        "linux"
    };
    assert_eq!(loaded.config["sidebar"]["platform"], json!(platform));
    let names: Vec<String> = loaded
        .files
        .iter()
        .filter_map(|f| f.file_name().map(|n| n.to_string_lossy().into_owned()))
        .collect();
    for want in [
        "niwaterm.config.ts",
        "colors.ts",
        "extra.json",
        "index.ts",
        "define-config.ts",
    ] {
        assert!(names.iter().any(|n| n == want), "{want} not in {names:?}");
    }
}

#[test]
fn functions_become_handles_that_can_be_called_with_niwa() {
    let dir = Dir::new("call");
    let entry = dir.write(
        "niwaterm.config.ts",
        r#"
export default {
  keybindings: (niwa) => { niwa.keybind("d", "split-horizontal"); return niwa.tab.create({ cwd: "/tmp" }); },
  add: (a: number, b: number) => a + b,
  menu: (text: string) => [{ label: `open ${text}`, run: () => text.length }],
};
"#,
    );
    let (mut engine, calls) = engine_with(Limits::default(), |method, _| match method {
        "niwa.tab.create" => HostReply::Value(json!({ "tabId": "t1" })),
        _ => HostReply::Value(Json::Null),
    });
    let config = engine.load(&entry).unwrap().config;
    assert_eq!(
        engine.call(fn_id(&config["add"]), &json!([2, 3])),
        Outcome::Done(json!(5))
    );
    assert_eq!(
        engine.call(fn_id(&config["keybindings"]), &json!([{ "$niwa": true }])),
        Outcome::Done(json!({ "tabId": "t1" }))
    );
    let calls: Vec<(String, Json)> = calls
        .borrow()
        .iter()
        .map(|(_, m, a)| (m.clone(), a.clone()))
        .collect();
    assert_eq!(
        calls,
        vec![
            ("niwa.keybind".to_owned(), json!(["d", "split-horizontal"])),
            ("niwa.tab.create".to_owned(), json!([{ "cwd": "/tmp" }])),
        ]
    );
    // 結果に含まれる関数も呼べる
    let Outcome::Done(items) = engine.call(fn_id(&config["menu"]), &json!("abc")) else {
        panic!("menu failed");
    };
    assert_eq!(items[0]["label"], json!("open abc"));
    let run = fn_id(&items[0]["run"]);
    assert_eq!(engine.call(run, &json!([])), Outcome::Done(json!(3)));
    engine.release(run);
    assert!(matches!(engine.call(run, &json!([])), Outcome::Failed(_)));
}

#[test]
fn tsx_files_build_ui_elements_with_the_package_jsx_runtime() {
    let dir = Dir::new("jsx");
    dir.write(
        "parts.tsx",
        r#"
import { Icon, Row, Text, type UiElement } from "@niwaterm/config";
const Branch = (props: { name: string }): UiElement => <Text tone="warning">{props.name}</Text>;
export const status = (branch: string) => (
  <Row gap={1}>
    <Icon name="git-branch" />
    <Branch name={branch} />
    {false}
    <>{3}</>
  </Row>
);
"#,
    );
    let entry = dir.write(
        "niwaterm.config.ts",
        r#"
import { Button } from "@niwaterm/config";
import { status } from "./parts.tsx";
export default { status, clicked: Button({ onClick: () => "hit" }, "go") };
"#,
    );
    let (mut engine, _) = engine();
    let config = engine.load(&entry).unwrap().config;
    let Outcome::Done(tree) = engine.call(fn_id(&config["status"]), &json!(["main"])) else {
        panic!("status failed");
    };
    assert_eq!(
        tree,
        json!({
            "$ui": "row",
            "props": { "gap": 1 },
            "children": [
                { "$ui": "icon", "props": { "name": "git-branch" }, "children": [] },
                { "$ui": "text", "props": { "tone": "warning" }, "children": ["main"] },
                "3",
            ],
        })
    );
    // 部品に入れたコールバックも呼べる
    let on_click = fn_id(&config["clicked"]["props"]["onClick"]);
    assert_eq!(
        engine.call(on_click, &json!([])),
        Outcome::Done(json!("hit"))
    );
}
#[test]
fn async_calls_wait_for_the_host_to_settle() {
    let dir = Dir::new("async");
    let entry = dir.write(
        "niwaterm.config.ts",
        r#"
export default {
  run: async (niwa) => {
    const r = await niwa.shell.run("git branch --show-current");
    const t = await niwa.shell.run("whoami");
    return `${r.stdout}/${t.stdout}`;
  },
  fail: async (niwa) => { await niwa.shell.run("x"); },
};
"#,
    );
    let (mut engine, calls) = engine_with(Limits::default(), |_, _| HostReply::Pending);
    let config = engine.load(&entry).unwrap().config;
    let Outcome::Pending(task) = engine.call(fn_id(&config["run"]), &json!([{ "$niwa": true }]))
    else {
        panic!("not pending");
    };
    let first = calls.borrow()[0].0;
    assert!(
        engine
            .settle(first, Ok(json!({ "stdout": "main" })))
            .is_empty()
    );
    let second = calls.borrow()[1].0;
    assert_eq!(
        engine.settle(second, Ok(json!({ "stdout": "me" }))),
        vec![(task, Outcome::Done(json!("main/me")))]
    );

    let Outcome::Pending(task) = engine.call(fn_id(&config["fail"]), &json!([{ "$niwa": true }]))
    else {
        panic!("not pending");
    };
    let request = calls.borrow()[2].0;
    let finished = engine.settle(request, Err("command failed".to_owned()));
    assert_eq!(finished.len(), 1);
    assert_eq!(finished[0].0, task);
    assert!(
        matches!(&finished[0].1, Outcome::Failed(e) if e.contains("command failed")),
        "{finished:?}"
    );
}

#[test]
fn timers_wait_on_the_host() {
    let dir = Dir::new("timer");
    let entry = dir.write(
        "niwaterm.config.ts",
        r#"
export default {
  later: () => new Promise((resolve) => setTimeout(() => resolve("done"), 50)),
  cancelled: () => { let hit = false; const id = setTimeout(() => { hit = true; }, 10); clearTimeout(id); return new Promise((r) => setTimeout(() => r(hit), 20)); },
};
"#,
    );
    let (mut engine, calls) = engine_with(Limits::default(), |method, _| match method {
        "timer.sleep" => HostReply::Pending,
        _ => HostReply::Value(Json::Null),
    });
    let config = engine.load(&entry).unwrap().config;
    let Outcome::Pending(task) = engine.call(fn_id(&config["later"]), &json!([])) else {
        panic!("not pending");
    };
    let (request, method, args) = calls.borrow()[0].clone();
    assert_eq!((method.as_str(), args), ("timer.sleep", json!([50])));
    assert_eq!(
        engine.settle(request, Ok(Json::Null)),
        vec![(task, Outcome::Done(json!("done")))]
    );

    let Outcome::Pending(task) = engine.call(fn_id(&config["cancelled"]), &json!([])) else {
        panic!("not pending");
    };
    let requests: Vec<u64> = calls.borrow()[1..].iter().map(|c| c.0).collect();
    assert_eq!(requests.len(), 2);
    assert!(engine.settle(requests[0], Ok(Json::Null)).is_empty());
    assert_eq!(
        engine.settle(requests[1], Ok(Json::Null)),
        vec![(task, Outcome::Done(json!(false)))]
    );
}

#[test]
fn console_goes_to_the_host() {
    let dir = Dir::new("console");
    let entry = dir.write(
        "niwaterm.config.ts",
        "console.log('hello', { a: 1 }); console.error(new Error('boom')); export default {};\n",
    );
    let (mut engine, calls) = engine();
    engine.load(&entry).unwrap();
    let calls = calls.borrow();
    assert_eq!(calls[0].1, "console");
    assert_eq!(calls[0].2, json!(["log", r#"hello {"a":1}"#]));
    assert_eq!(calls[1].2[0], json!("error"));
    assert!(calls[1].2[1].as_str().unwrap().contains("boom"));
}

#[test]
fn a_failed_reload_keeps_the_last_good_config() {
    let dir = Dir::new("reload");
    let entry = dir.write("niwaterm.config.ts", "export default { f: () => 1 };\n");
    let (mut engine, _) = engine();
    let first = engine.load(&entry).unwrap().config;
    dir.write("niwaterm.config.ts", "export default { f: () => ;\n");
    let err = engine.load(&entry).unwrap_err();
    assert!(err.contains("niwaterm.config.ts"), "{err}");
    assert_eq!(
        engine.call(fn_id(&first["f"]), &json!([])),
        Outcome::Done(json!(1))
    );

    dir.write("niwaterm.config.ts", "throw new Error('broken config');\n");
    let err = engine.load(&entry).unwrap_err();
    assert!(err.contains("broken config"), "{err}");
    assert_eq!(
        engine.call(fn_id(&first["f"]), &json!([])),
        Outcome::Done(json!(1))
    );

    // 読み込めたら、前の設定の関数はもう呼べない
    dir.write("niwaterm.config.ts", "export default { f: () => 2 };\n");
    let second = engine.load(&entry).unwrap().config;
    assert!(matches!(
        engine.call(fn_id(&first["f"]), &json!([])),
        Outcome::Failed(_)
    ));
    assert_eq!(
        engine.call(fn_id(&second["f"]), &json!([])),
        Outcome::Done(json!(2))
    );
}

#[test]
fn relative_imports_are_read_fresh_on_reload() {
    let dir = Dir::new("fresh");
    dir.write("parts/value.ts", "export const value = 1;\n");
    let entry = dir.write(
        "niwaterm.config.ts",
        "import { value } from './parts/value';\nexport default { value };\n",
    );
    let (mut engine, _) = engine();
    assert_eq!(engine.load(&entry).unwrap().config["value"], json!(1));
    dir.write("parts/value.ts", "export const value = 2;\n");
    assert_eq!(engine.load(&entry).unwrap().config["value"], json!(2));
}

#[test]
fn runaway_code_is_stopped() {
    let limits = Limits {
        load: Duration::from_millis(200),
        call: Duration::from_millis(200),
        ..Limits::default()
    };
    let dir = Dir::new("runaway");
    let entry = dir.write(
        "niwaterm.config.ts",
        "while (true) {}\nexport default {};\n",
    );
    let (mut engine, _) = engine_with(limits, |_, _| HostReply::Value(Json::Null));
    let started = Instant::now();
    assert!(engine.load(&entry).is_err());
    assert!(started.elapsed() < Duration::from_secs(2));

    let entry = dir.write(
        "niwaterm.config.ts",
        r#"
export default {
  spin: () => { for (;;) {} },
  spinLater: async () => { await null; for (;;) {} },
  recurse: () => { const f = (n) => f(n + 1) + 1; return f(0); },
  hog: () => { const a = []; for (;;) a.push(new Array(100000).fill(1)); },
  ok: () => "alive",
};
"#,
    );
    let config = engine.load(&entry).unwrap().config;
    for name in ["spin", "spinLater", "recurse", "hog"] {
        let started = Instant::now();
        let out = engine.call(fn_id(&config[name]), &json!([]));
        assert!(
            matches!(out, Outcome::Failed(_) | Outcome::Rejected(_)),
            "{name}: {out:?}"
        );
        assert!(started.elapsed() < Duration::from_secs(2), "{name}");
    }
    // 止めたあとも同じ設定を使い続けられる
    assert_eq!(
        engine.call(fn_id(&config["ok"]), &json!([])),
        Outcome::Done(json!("alive"))
    );
}

#[test]
fn node_builtins_are_reported() {
    let dir = Dir::new("node");
    let entry = dir.write(
        "niwaterm.config.ts",
        "import { homedir } from 'node:os';\nexport default { home: homedir() };\n",
    );
    let (mut engine, _) = engine();
    let err = engine.load(&entry).unwrap_err();
    assert!(err.contains("node:os"), "{err}");
}

#[test]
fn node_modules_packages_are_resolved() {
    let dir = Dir::new("node-modules");
    dir.write(
        "node_modules/greet/package.json",
        r#"{ "name": "greet", "exports": { ".": { "import": "./esm/index.js" } } }"#,
    );
    dir.write(
        "node_modules/greet/esm/index.js",
        "export const greet = (n) => `hi ${n}`;\n",
    );
    let entry = dir.write(
        "niwaterm.config.ts",
        "import { greet } from 'greet';\nexport default { text: greet('niwa') };\n",
    );
    let (mut engine, _) = engine();
    assert_eq!(
        engine.load(&entry).unwrap().config["text"],
        json!("hi niwa")
    );
}

#[test]
fn cyclic_values_are_rejected() {
    let dir = Dir::new("cycle");
    let entry = dir.write(
        "niwaterm.config.ts",
        "const a: any = {}; a.self = a;\nexport default { a, f: () => a };\n",
    );
    let (mut engine, _) = engine();
    assert!(engine.load(&entry).is_err());
}

#[cfg(unix)]
#[test]
fn a_symlinked_entry_imports_relative_to_the_link() {
    let dir = Dir::new("symlink");
    let real = dir.write(
        "dotfiles/niwaterm.config.ts",
        "import { v } from './local';\nexport default { v };\n",
    );
    dir.write("config/local.ts", "export const v = 'beside the link';\n");
    let link = dir.0.join("config/niwaterm.config.ts");
    std::os::unix::fs::symlink(&real, &link).unwrap();
    let (mut engine, _) = engine();
    assert_eq!(
        engine.load(&link).unwrap().config["v"],
        json!("beside the link")
    );
}

#[test]
fn snapshots_notice_edits_removals_and_new_files() {
    use super::watcher::Snapshot;
    let dir = Dir::new("snapshot");
    let a = dir.write("a.ts", "export const a = 1;\n");
    let b = dir.0.join("b.ts");
    let paths = vec![a.clone(), b.clone()];
    let first = Snapshot::take(&paths);
    assert_eq!(Snapshot::take(&paths), first);
    dir.write("a.ts", "export const a = 22;\n");
    let edited = Snapshot::take(&paths);
    assert_ne!(edited, first);
    dir.write("b.ts", "export const b = 1;\n");
    let created = Snapshot::take(&paths);
    assert_ne!(created, edited);
    std::fs::remove_file(&a).unwrap();
    assert_ne!(Snapshot::take(&paths), created);
}

#[test]
fn promises_settled_on_the_spot_stay_promises() {
    let dir = Dir::new("settled");
    let entry = dir.write(
        "niwaterm.config.ts",
        "export default { ok: async () => 1, ng: async () => { throw new Error('boom'); }, sync: () => { throw new Error('sync'); } };\n",
    );
    let (mut engine, _) = engine();
    let config = engine.load(&entry).unwrap().config;
    assert_eq!(
        engine.call(fn_id(&config["ok"]), &json!([])),
        Outcome::Resolved(json!(1))
    );
    assert!(
        matches!(engine.call(fn_id(&config["ng"]), &json!([])), Outcome::Rejected(e) if e.contains("boom"))
    );
    assert!(
        matches!(engine.call(fn_id(&config["sync"]), &json!([])), Outcome::Failed(e) if e.contains("sync"))
    );
}

#[test]
fn the_package_entry_is_found_while_developing() {
    let entry = super::config_package_entry().expect("packages/config/src/index.ts");
    assert!(entry.ends_with("index.ts"));
    assert!(entry.parent().unwrap().join("define-config.ts").is_file());
}

#[test]
fn a_missing_config_is_no_config() {
    let dir = Dir::new("missing");
    let entry = dir.write("niwaterm.config.ts", "export default { f: () => 1 };\n");
    let (mut engine, _) = engine();
    let first = engine.load(&entry).unwrap().config;
    std::fs::remove_file(&entry).unwrap();
    let loaded = engine.load(&entry).unwrap();
    assert_eq!(loaded.config, Json::Null);
    assert!(loaded.files.is_empty());
    assert!(matches!(
        engine.call(fn_id(&first["f"]), &json!([])),
        Outcome::Failed(_)
    ));
}

#[test]
fn syntax_errors_say_where() {
    let dir = Dir::new("syntax");
    let entry = dir.write(
        "niwaterm.config.ts",
        "export default {\n  a: 1,\n  b: ,\n};\n",
    );
    let (mut engine, _) = engine();
    let err = engine.load(&entry).unwrap_err();
    assert!(err.contains("niwaterm.config.ts"), "{err}");
    assert!(err.contains("3行目6桁目"), "{err}");
}

#[test]
fn a_missing_relative_import_is_reported() {
    let dir = Dir::new("missing-import");
    let entry = dir.write(
        "niwaterm.config.ts",
        "import { x } from './nowhere';\nexport default { x };\n",
    );
    let (mut engine, _) = engine();
    let err = engine.load(&entry).unwrap_err();
    assert!(err.contains("./nowhere"), "{err}");
}

#[test]
fn a_stale_package_in_node_modules_is_ignored() {
    let dir = Dir::new("stale-package");
    dir.write(
        "node_modules/@niwaterm/config/package.json",
        r#"{ "name": "@niwaterm/config", "exports": { ".": "./index.js" } }"#,
    );
    dir.write(
        "node_modules/@niwaterm/config/index.js",
        "export const defineConfig = () => ({ stale: true });\n",
    );
    let entry = dir.write(
        "niwaterm.config.ts",
        "import { defineConfig } from '@niwaterm/config';\nexport default defineConfig({ appearance: { fontSize: 11 } });\n",
    );
    let (mut engine, _) = engine();
    let config = engine.load(&entry).unwrap().config;
    assert_eq!(config, json!({ "appearance": { "fontSize": 11 } }));
}

#[cfg(unix)]
#[test]
fn a_broken_symlink_beside_the_config_does_not_matter() {
    let dir = Dir::new("broken-link");
    std::os::unix::fs::symlink(dir.0.join("gone.ts"), dir.0.join("dangling.ts")).unwrap();
    let entry = dir.write("niwaterm.config.ts", "export default { ok: true };\n");
    let (mut engine, _) = engine();
    assert_eq!(engine.load(&entry).unwrap().config, json!({ "ok": true }));
}

#[test]
fn a_staged_config_is_used_only_after_commit() {
    let dir = Dir::new("staged");
    let entry = dir.write("niwaterm.config.ts", "export default { f: () => 1 };\n");
    let (mut engine, _) = engine();
    let first = engine.load(&entry).unwrap().config;
    dir.write("niwaterm.config.ts", "export default { f: () => 2 };\n");
    let staged = engine.stage(&entry).unwrap().config;
    assert_eq!(
        engine.call(fn_id(&first["f"]), &json!([])),
        Outcome::Done(json!(1))
    );
    engine.discard();
    assert_eq!(
        engine.call(fn_id(&first["f"]), &json!([])),
        Outcome::Done(json!(1))
    );
    assert!(matches!(
        engine.call(fn_id(&staged["f"]), &json!([])),
        Outcome::Failed(_)
    ));
    // 捨てた設定の番号は使い回さない
    let next = engine.stage(&entry).unwrap().config;
    assert_ne!(fn_id(&next["f"]), fn_id(&staged["f"]));
    engine.commit();
    assert_eq!(
        engine.call(fn_id(&next["f"]), &json!([])),
        Outcome::Done(json!(2))
    );
}

#[test]
fn a_call_waiting_across_a_reload_runs_to_the_end() {
    let dir = Dir::new("reload-pending");
    let entry = dir.write(
        "niwaterm.config.ts",
        r#"
export default {
  reload: async (niwa) => {
    await niwa.reloadConfig();
    niwa.notify({ title: "old" });
    return "done";
  },
};
"#,
    );
    let (mut engine, calls) = engine_with(Limits::default(), |method, _| match method {
        "niwa.reloadConfig" => HostReply::Pending,
        _ => HostReply::Value(Json::Null),
    });
    let config = engine.load(&entry).unwrap().config;
    let Outcome::Pending(task) = engine.call(fn_id(&config["reload"]), &json!([{ "$niwa": true }]))
    else {
        panic!("not pending");
    };
    let request = calls.borrow()[0].0;

    dir.write("niwaterm.config.ts", "export default { f: () => 2 };\n");
    let next = engine.load(&entry).unwrap().config;
    assert_eq!(
        engine.settle(request, Ok(Json::Null)),
        vec![(task, Outcome::Done(json!("done")))]
    );
    assert_eq!(calls.borrow().last().unwrap().1, "niwa.notify");
    assert_eq!(
        engine.call(fn_id(&next["f"]), &json!([])),
        Outcome::Done(json!(2))
    );
}

#[test]
fn ui_dialog_returns_a_handle_that_calls_the_app_by_number() {
    let dir = Dir::new("ui-dialog");
    let entry = dir.write(
        "niwaterm.config.ts",
        r#"
export default {
  open: async (niwa) => {
    const dlg = niwa.ui.sheet({ $ui: "sheet", props: {}, children: [] }, { onChange: () => 1 });
    dlg.update({ $ui: "sheet", props: { title: "2" }, children: [] });
    const res = await dlg.result;
    dlg.close();
    return res;
  },
};
"#,
    );
    let (mut engine, calls) = engine_with(Limits::default(), |method, _| match method {
        "niwa.ui.__dialog.open" => HostReply::Value(json!(7)),
        "niwa.ui.__dialog.result" => HostReply::Pending,
        _ => HostReply::Value(Json::Null),
    });
    let config = engine.load(&entry).unwrap().config;
    let Outcome::Pending(task) = engine.call(fn_id(&config["open"]), &json!([{ "$niwa": true }]))
    else {
        panic!("not pending");
    };
    let methods: Vec<String> = calls.borrow().iter().map(|(_, m, _)| m.clone()).collect();
    assert_eq!(
        methods,
        vec![
            "niwa.ui.__dialog.open",
            "niwa.ui.__dialog.result",
            "niwa.ui.__dialog.update"
        ]
    );
    let open_args = calls.borrow()[0].2.clone();
    assert_eq!(open_args[0], json!("sheet"));
    // onChangeは関数の目印でアプリへ渡る
    assert!(open_args[2]["onChange"]["$fn"].is_number());
    assert_eq!(
        calls.borrow()[2].2,
        json!([7, { "$ui": "sheet", "props": { "title": "2" }, "children": [] }])
    );
    let request = calls.borrow()[1].0;
    let result = json!({ "action": "ok", "values": { "q": "x" } });
    assert_eq!(
        engine.settle(request, Ok(result.clone())),
        vec![(task, Outcome::Done(result))]
    );
    assert_eq!(calls.borrow().last().unwrap().1, "niwa.ui.__dialog.close");
}
