//! サーバーのJS（js/main.ts）を動かす内蔵QuickJS。
//!
//! JSからRust側へは`__host`（js/host.d.ts）で頼みごとをし、頼みごとは[`Command`]として溜めて、
//! イベントループが[`JsHost::drain`]で受け取って実行する。JSを呼んでいる最中に接続やタイマーを
//! 直接触らないため。Rust側からJSへは`__niwaServer`の関数を呼んで出来事を伝える。

use std::{cell::RefCell, rc::Rc};

use crate::config::{self, ConfigVms};

use rquickjs::{
    CatchResultExt, Context, Ctx, Function, Object, Runtime, Value, function::IntoArgs,
};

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
    ResizeTerminal {
        id: String,
        cols: u16,
        rows: u16,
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
    options: &serde_json::Value,
) -> rquickjs::Result<()> {
    let host = Object::new(ctx.clone())?;
    host.set("options", options.to_string())?;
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
        Function::new(ctx.clone(), move |id: String, cols: f64, rows: f64| {
            c.borrow_mut().push(Command::ResizeTerminal {
                id,
                cols: to_size(cols),
                rows: to_size(rows),
            });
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
    pub fn new(source: &str, options: &serde_json::Value) -> Result<Self, String> {
        let rt = Runtime::new().map_err(|e| e.to_string())?;
        let ctx = Context::full(&rt).map_err(|e| e.to_string())?;
        let commands = Rc::new(RefCell::new(Vec::new()));
        let configs = ConfigVms::default();
        ctx.with(|ctx| -> Result<(), String> {
            install_host(&ctx, &commands, &configs, options)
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

    pub fn connected(&self, conn: u64, client: &str) {
        self.call("connected", (conn as f64, client.to_owned()));
    }

    /// 制御チャネルに届いたJSON（handshakeの後）
    pub fn message(&self, conn: u64, text: &str) {
        self.call("message", (conn as f64, text.to_owned()));
    }

    pub fn disconnected(&self, conn: u64) {
        self.call("disconnected", (conn as f64,));
    }

    pub fn timer(&self, id: u64) {
        self.call("timer", (id as f64,));
    }

    /// 端末の出来事。`event`はJSON（js/host.d.tsの`TerminalEvent`）
    pub fn terminal(&self, id: &str, event: &str) {
        self.call("terminal", (id.to_owned(), event.to_owned()));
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
        JsHost::new(source, &serde_json::json!({}))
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
              connected(conn, client) { __host.send(conn, "hi " + client); },
              message(conn, text) {
                Promise.resolve().then(() => __host.send(conn, text.toUpperCase()));
              },
              disconnected(conn) { __host.close(conn); },
              timer(id) { __host.setTimer(id, 5); __host.clearTimer(id + 1); },
            };
            "#,
        )
        .unwrap();
        host.connected(3, "gui");
        host.message(3, "ping");
        host.timer(7);
        host.disconnected(3);
        assert_eq!(
            host.drain(),
            vec![
                Command::Send {
                    conn: 3,
                    text: "hi gui".into()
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
