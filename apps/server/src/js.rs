//! サーバーのJS（js/main.ts）を動かす内蔵QuickJS。
//!
//! JSからRust側へは`__host`（js/host.d.ts）で頼みごとをし、頼みごとは[`Command`]として溜めて、
//! イベントループが[`JsHost::drain`]で受け取って実行する。JSを呼んでいる最中に接続やタイマーを
//! 直接触らないため。Rust側からJSへは`__niwaServer`の関数を呼んで出来事を伝える。

use std::{cell::RefCell, rc::Rc};

use crate::config::{self, ConfigVms};
use crate::state_file;
use crate::terminal::Terminals;
use niwaterm_term::vt::Capture;

use rquickjs::{
    CatchResultExt, Context, Ctx, Exception, Function, Object, Runtime, Value, function::IntoArgs,
};

/// 端末への操作（[`Command::Terminal`]）
#[derive(Debug, Clone, PartialEq)]
pub enum TerminalOp {
    /// PTYへそのまま書く
    Write(Vec<u8>),
    /// 貼り付け（bracketed pasteが有効なら囲む）
    Paste(String),
    /// シェルが入力を受け取れるようになってから流す。`timeout_ms`を過ぎたら待たずに流す
    RunWhenReady {
        command: String,
        timeout_ms: u64,
    },
    /// PTYを経由せず画面へ直接書く
    Notice(String),
    SetScrollback(u64),
    Resize {
        cols: u16,
        rows: u16,
        cell_width: u32,
        cell_height: u32,
    },
}

/// JSからイベントループへの頼みごと
#[derive(Debug, Clone, PartialEq)]
pub enum Command {
    /// 制御チャネルへ送る
    Send {
        conn: u64,
        text: String,
    },
    /// 接続を切る
    Close {
        conn: u64,
    },
    /// `ms`ミリ秒後に`__niwaServer.timer(id)`を呼ぶ。同じ`id`があれば置き換える
    SetTimer {
        id: u64,
        ms: u64,
    },
    ClearTimer {
        id: u64,
    },
    /// シェルを起動する。`options`はJSON（js/host.d.tsの`SpawnTerminalOptions`）。
    /// 結果は`__niwaServer.terminal(id, {type: "spawned" | "spawnFailed"})`で返す
    SpawnTerminal {
        id: String,
        options: String,
    },
    KillTerminal {
        id: String,
    },
    /// イベントループを終える
    Exit,
    /// 端末`id`への操作。起動（`SpawnTerminal`）と同じ順に積むので、起動の直後に頼んでも届く
    Terminal {
        id: String,
        op: TerminalOp,
    },
    /// 接続`conn`のチャネル`channel`へ端末のストリームを流す。同じチャネルに別の端末があれば外す
    AttachTerminal {
        conn: u64,
        id: String,
        channel: u32,
    },
    DetachTerminal {
        conn: u64,
        channel: u32,
    },
    /// PTYを使わずに子プロセスを動かす。`options`はJSON（js/host.d.tsの`runProcess`）。
    /// 終わったら`__niwaServer.process(id, 結果)`を呼ぶ
    RunProcess {
        id: u64,
        options: String,
    },
    /// tailnetの待ち受け（`server.remote.*`）への頼み。`request`はJSON（js/host.d.tsの`remote`）。
    /// 答えは`__niwaServer.remote(id, 答え)`で返す
    Remote {
        id: u64,
        request: String,
    },
}

pub struct JsHost {
    commands: Rc<RefCell<Vec<Command>>>,
    configs: ConfigVms,
    ctx: Context,
    // ctxより後に捨てる（フィールドは宣言順に捨てられる）
    _rt: Runtime,
}

/// JSの数値をidとして読む。負・非数は0に寄せる（JSが振るidは1以上）
fn to_id(value: f64) -> u64 {
    if value.is_finite() && value > 0.0 {
        value as u64
    } else {
        0
    }
}

/// 端末の桁数・行数。範囲外は1〜u16の上限へ寄せる（JS側で検証済みの値が来る）
fn to_size(value: f64) -> u16 {
    if value.is_finite() {
        value.clamp(1.0, f64::from(u16::MAX)) as u16
    } else {
        1
    }
}

/// セルの寸法（ピクセル）。範囲外は1へ寄せる
fn to_pixels(value: f64) -> u32 {
    if value.is_finite() && value >= 1.0 {
        value.min(f64::from(u32::MAX)) as u32
    } else {
        1
    }
}

/// 端末のストリームのチャネル番号。範囲外は0（制御チャネル）にし、イベントループが捨てる
fn to_channel(value: f64) -> u32 {
    if value.is_finite() && value >= 1.0 && value <= f64::from(u32::MAX) {
        value as u32
    } else {
        0
    }
}

fn install_host<'js>(
    ctx: &Ctx<'js>,
    commands: &Rc<RefCell<Vec<Command>>>,
    configs: &ConfigVms,
    terminals: &Terminals,
    options: &serde_json::Value,
) -> rquickjs::Result<()> {
    let host = Object::new(ctx.clone())?;
    host.set("options", options.to_string())?;
    let state_dir = options["stateDir"].as_str().map(std::path::PathBuf::from);
    let dir = state_dir.clone();
    host.set(
        "readStateFile",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, name: String| {
            let Some(dir) = &dir else {
                return Ok(None);
            };
            state_file::read(dir, &name).map_err(|e| Exception::throw_message(&ctx, &e))
        })?,
    )?;
    host.set(
        "writeStateFile",
        Function::new(
            ctx.clone(),
            move |ctx: Ctx<'js>, name: String, text: String| {
                let Some(dir) = &state_dir else {
                    return Err(Exception::throw_message(
                        &ctx,
                        "the server has no state directory",
                    ));
                };
                state_file::write(dir, &name, &text).map_err(|e| Exception::throw_message(&ctx, &e))
            },
        )?,
    )?;
    let variant = options["appVariant"]
        .as_str()
        .unwrap_or_default()
        .to_owned();
    let v = variant.clone();
    host.set(
        "autostartShow",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>| {
            crate::autostart::show(&v)
                .map(|status| status.to_string())
                .map_err(|e| Exception::throw_message(&ctx, &e))
        })?,
    )?;
    let log_dir = options["stateDir"].as_str().map(std::path::PathBuf::from);
    host.set(
        "autostartSet",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, enabled: bool| {
            crate::autostart::set(&variant, log_dir.as_deref(), enabled)
                .map(|status| status.to_string())
                .map_err(|e| Exception::throw_message(&ctx, &e))
        })?,
    )?;
    config::install(ctx, &host, configs)?;
    let c = commands.clone();
    host.set(
        "send",
        Function::new(ctx.clone(), move |conn: f64, text: String| {
            c.borrow_mut().push(Command::Send {
                conn: to_id(conn),
                text,
            });
        })?,
    )?;
    let c = commands.clone();
    host.set(
        "close",
        Function::new(ctx.clone(), move |conn: f64| {
            c.borrow_mut().push(Command::Close { conn: to_id(conn) });
        })?,
    )?;
    let c = commands.clone();
    host.set(
        "setTimer",
        Function::new(ctx.clone(), move |id: f64, ms: f64| {
            let ms = if ms.is_finite() && ms > 0.0 {
                ms as u64
            } else {
                0
            };
            c.borrow_mut().push(Command::SetTimer { id: to_id(id), ms });
        })?,
    )?;
    let c = commands.clone();
    host.set(
        "clearTimer",
        Function::new(ctx.clone(), move |id: f64| {
            c.borrow_mut().push(Command::ClearTimer { id: to_id(id) });
        })?,
    )?;
    let c = commands.clone();
    host.set(
        "spawnTerminal",
        Function::new(ctx.clone(), move |id: String, options: String| {
            c.borrow_mut().push(Command::SpawnTerminal { id, options });
        })?,
    )?;
    let c = commands.clone();
    host.set(
        "killTerminal",
        Function::new(ctx.clone(), move |id: String| {
            c.borrow_mut().push(Command::KillTerminal { id });
        })?,
    )?;
    let c = commands.clone();
    host.set(
        "resizeTerminal",
        Function::new(
            ctx.clone(),
            move |id: String, cols: f64, rows: f64, cell_width: f64, cell_height: f64| {
                let op = TerminalOp::Resize {
                    cols: to_size(cols),
                    rows: to_size(rows),
                    cell_width: to_pixels(cell_width),
                    cell_height: to_pixels(cell_height),
                };
                c.borrow_mut().push(Command::Terminal { id, op });
            },
        )?,
    )?;
    let c = commands.clone();
    host.set(
        "writeTerminal",
        Function::new(ctx.clone(), move |id: String, text: String| {
            let op = TerminalOp::Write(text.into_bytes());
            c.borrow_mut().push(Command::Terminal { id, op });
        })?,
    )?;
    let c = commands.clone();
    host.set(
        "writeTerminalBytes",
        Function::new(ctx.clone(), move |id: String, bytes: Vec<u8>| {
            let op = TerminalOp::Write(bytes);
            c.borrow_mut().push(Command::Terminal { id, op });
        })?,
    )?;
    let c = commands.clone();
    host.set(
        "pasteTerminal",
        Function::new(ctx.clone(), move |id: String, text: String| {
            let op = TerminalOp::Paste(text);
            c.borrow_mut().push(Command::Terminal { id, op });
        })?,
    )?;
    let c = commands.clone();
    host.set(
        "runTerminalCommand",
        Function::new(
            ctx.clone(),
            move |id: String, command: String, timeout_ms: f64| {
                let op = TerminalOp::RunWhenReady {
                    command,
                    timeout_ms: to_id(timeout_ms),
                };
                c.borrow_mut().push(Command::Terminal { id, op });
            },
        )?,
    )?;
    let c = commands.clone();
    host.set(
        "noticeTerminal",
        Function::new(ctx.clone(), move |id: String, text: String| {
            let op = TerminalOp::Notice(text);
            c.borrow_mut().push(Command::Terminal { id, op });
        })?,
    )?;
    let c = commands.clone();
    host.set(
        "setTerminalScrollback",
        Function::new(ctx.clone(), move |id: String, lines: f64| {
            let op = TerminalOp::SetScrollback(to_id(lines));
            c.borrow_mut().push(Command::Terminal { id, op });
        })?,
    )?;
    host.set(
        "dirExists",
        Function::new(ctx.clone(), |path: String| {
            std::path::Path::new(&path).is_dir()
        })?,
    )?;
    host.set(
        "fileExists",
        Function::new(ctx.clone(), |path: String| {
            std::path::Path::new(&path).is_file()
        })?,
    )?;
    host.set(
        "writeGuestConfig",
        Function::new(
            ctx.clone(),
            |ctx: Ctx<'js>, conn: f64, entry: String, files: String| {
                let files: Vec<(String, String)> =
                    serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(&files)
                        .map_err(|e| Exception::throw_message(&ctx, &e.to_string()))?
                        .into_iter()
                        .map(|(rel, text)| (rel, text.as_str().unwrap_or_default().to_owned()))
                        .collect();
                crate::guest_config::write(conn as u64, &entry, &files)
                    .map(|path| path.to_string_lossy().into_owned())
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        )?,
    )?;
    host.set(
        "removeGuestConfig",
        Function::new(ctx.clone(), |conn: f64| {
            crate::guest_config::remove(conn as u64)
        })?,
    )?;
    host.set(
        "tempDir",
        Function::new(ctx.clone(), || {
            std::env::temp_dir().to_string_lossy().into_owned()
        })?,
    )?;
    host.set(
        "takeFile",
        Function::new(ctx.clone(), |path: String| {
            let bytes = std::fs::read(&path).ok();
            let _ = std::fs::remove_file(&path);
            bytes
        })?,
    )?;
    let c = commands.clone();
    host.set(
        "runProcess",
        Function::new(ctx.clone(), move |id: f64, options: String| {
            c.borrow_mut().push(Command::RunProcess {
                id: to_id(id),
                options,
            });
        })?,
    )?;
    let c = commands.clone();
    host.set(
        "remote",
        Function::new(ctx.clone(), move |id: f64, request: String| {
            c.borrow_mut().push(Command::Remote {
                id: to_id(id),
                request,
            });
        })?,
    )?;
    let c = commands.clone();
    host.set(
        "exit",
        Function::new(ctx.clone(), move || c.borrow_mut().push(Command::Exit))?,
    )?;
    let t = terminals.clone();
    host.set(
        "captureTerminal",
        Function::new(ctx.clone(), move |id: String, lines: String| {
            let lines = match serde_json::from_str::<serde_json::Value>(&lines) {
                Ok(serde_json::Value::String(s)) if s == "all" => Capture::All,
                Ok(serde_json::Value::Number(n)) => {
                    n.as_u64().map_or(Capture::Screen, Capture::Last)
                }
                _ => Capture::Screen,
            };
            t.borrow()
                .get(&id)
                .map(|t| t.capture(lines))
                .unwrap_or_default()
        })?,
    )?;
    let c = commands.clone();
    host.set(
        "attachTerminal",
        Function::new(ctx.clone(), move |conn: f64, id: String, channel: f64| {
            c.borrow_mut().push(Command::AttachTerminal {
                conn: to_id(conn),
                id,
                channel: to_channel(channel),
            });
        })?,
    )?;
    let c = commands.clone();
    host.set(
        "detachTerminal",
        Function::new(ctx.clone(), move |conn: f64, channel: f64| {
            c.borrow_mut().push(Command::DetachTerminal {
                conn: to_id(conn),
                channel: to_channel(channel),
            });
        })?,
    )?;
    host.set(
        "log",
        Function::new(ctx.clone(), |level: String, message: String| {
            eprintln!("[js:{level}] {message}");
        })?,
    )?;
    ctx.globals().set("__host", host)
}

impl Drop for JsHost {
    fn drop(&mut self) {
        // 設定VMが持つJSの関数（Persistent）を、Runtimeより先に手放す
        self.configs.clear();
    }
}

impl JsHost {
    /// `options`はJSへ`__host.options`（JSONの文字列）で渡す起動時の設定
    pub fn new(
        source: &str,
        options: &serde_json::Value,
        terminals: &Terminals,
    ) -> Result<Self, String> {
        let rt = Runtime::new().map_err(|e| e.to_string())?;
        let ctx = Context::full(&rt).map_err(|e| e.to_string())?;
        let commands = Rc::new(RefCell::new(Vec::new()));
        let configs = ConfigVms::default();
        ctx.with(|ctx| -> Result<(), String> {
            install_host(&ctx, &commands, &configs, terminals, options)
                .catch(&ctx)
                .map_err(|e| e.to_string())?;
            ctx.eval::<(), _>(source)
                .catch(&ctx)
                .map_err(|e| e.to_string())?;
            while ctx.execute_pending_job() {}
            let server: Value = ctx
                .globals()
                .get("__niwaServer")
                .map_err(|e| e.to_string())?;
            if server.is_object() {
                Ok(())
            } else {
                Err("the server script did not set __niwaServer".into())
            }
        })?;
        Ok(Self {
            commands,
            configs,
            ctx,
            _rt: rt,
        })
    }

    /// `__niwaServer[name](...args)`を呼び、Promiseの続きまで走らせる。JSの例外はログに出して捨てる
    /// （1つの出来事の処理で落ちても、ほかの接続やタイマーは動かし続けるため）
    fn call<A>(&self, name: &str, args: A)
    where
        A: for<'js> IntoArgs<'js>,
    {
        self.ctx.with(|ctx| {
            let result = ctx
                .globals()
                .get::<_, Object>("__niwaServer")
                .and_then(|server| server.get::<_, Function>(name))
                .and_then(|f| f.call::<_, ()>(args))
                .catch(&ctx);
            if let Err(e) = result {
                eprintln!("[niwaterm-server] __niwaServer.{name} threw: {e}");
            }
            while ctx.execute_pending_job() {}
        });
    }

    /// helloを受けて繋いだ。`remote`はホストPCの外から繋いできたか
    pub fn connected(&self, conn: u64, client: &str, remote: bool) {
        self.call("connected", (conn as f64, client.to_owned(), remote));
    }

    /// 制御チャネルに届いたJSON（handshakeの後）
    pub fn message(&self, conn: u64, text: &str) {
        self.call("message", (conn as f64, text.to_owned()));
    }

    pub fn disconnected(&self, conn: u64) {
        self.call("disconnected", (conn as f64,));
    }

    /// 端末へ入力してくる接続が替わった（複数のクライアントの調停に使う）
    pub fn typed(&self, conn: u64) {
        self.call("typed", (conn as f64,));
    }

    pub fn timer(&self, id: u64) {
        self.call("timer", (id as f64,));
    }

    /// 端末の出来事。`event`はJSON（js/host.d.tsの`TerminalEvent`）
    pub fn terminal(&self, id: &str, event: &str) {
        self.call("terminal", (id.to_owned(), event.to_owned()));
    }

    /// `runProcess`で動かした子プロセスが終わった。`result`はJSON
    pub fn process(&self, id: u64, result: &str) {
        self.call("process", (id as f64, result.to_owned()));
    }

    /// tailnetの待ち受けへの頼み（`__host.remote`）の答え。`answer`はJSON
    pub fn remote(&self, id: u64, answer: &str) {
        self.call("remote", (id as f64, answer.to_owned()));
    }

    /// 溜まった頼みごとを受け取る
    pub fn drain(&self) -> Vec<Command> {
        std::mem::take(&mut self.commands.borrow_mut())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn new_host(source: &str) -> Result<JsHost, String> {
        JsHost::new(source, &serde_json::json!({}), &Terminals::default())
    }

    #[test]
    fn script_must_set_server_object() {
        let err = new_host("1").err().unwrap();
        assert!(err.contains("__niwaServer"), "{err}");
    }

    #[test]
    fn calls_into_js_and_collects_commands() {
        let host = new_host(
            r#"
            globalThis.__niwaServer = {
              connected(conn, client, remote) { __host.send(conn, "hi " + client + " " + remote); },
              message(conn, text) {
                Promise.resolve().then(() => __host.send(conn, text.toUpperCase()));
              },
              disconnected(conn) { __host.close(conn); },
              timer(id) { __host.setTimer(id, 5); __host.clearTimer(id + 1); },
            };
            "#,
        )
        .unwrap();
        host.connected(3, "gui", false);
        host.message(3, "ping");
        host.timer(7);
        host.disconnected(3);
        assert_eq!(
            host.drain(),
            vec![
                Command::Send {
                    conn: 3,
                    text: "hi gui false".into()
                },
                // Promiseの続きも呼び出しの中で走り切る
                Command::Send {
                    conn: 3,
                    text: "PING".into()
                },
                Command::SetTimer { id: 7, ms: 5 },
                Command::ClearTimer { id: 8 },
                Command::Close { conn: 3 },
            ]
        );
        assert!(host.drain().is_empty());
    }

    #[test]
    fn exception_in_handler_does_not_poison_host() {
        let host = new_host(
            r#"
            globalThis.__niwaServer = {
              connected() {}, disconnected() {}, timer() {},
              message(conn, text) {
                if (text === "boom") throw new Error("boom");
                __host.send(conn, text);
              },
            };
            "#,
        )
        .unwrap();
        host.message(1, "boom");
        host.message(1, "ok");
        assert_eq!(
            host.drain(),
            vec![Command::Send {
                conn: 1,
                text: "ok".into()
            }]
        );
    }
}
