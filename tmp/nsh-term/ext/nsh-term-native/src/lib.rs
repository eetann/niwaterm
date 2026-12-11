//! 試作2: nsh-baseのTerminal（vteエミュレータ）にConPTYをつなぐ。
//! PTYの読み書きはRust内で完結させ、QuickJSにはバイト列を通さない。

use std::{
    cell::RefCell,
    io::{Read, Write},
    rc::Rc,
    time::Instant,
};

mod config_vm;
mod ghostty_emu;

use nsh_base::{Terminal, TerminalApi, TerminalEmulatorFactory, TerminalEvent, terminal};
use nsh_core::prelude::*;
use portable_pty::{Child, CommandBuilder, MasterPty, NativePtySystem, PtySize, PtySystem};

#[native_module("nsh-term-native")]
fn native(registry: &mut Registry) {
    registry.register::<Shell>().class::<config_vm::ConfigVm>();
}

/// The props of [`Shell`].
#[derive(Debug, Clone, PartialEq, Props)]
pub struct ShellProps {
    /// The program to start (default powershell.exe).
    pub program: Prop<Option<SharedString>>,
    /// Use libghostty-vt instead of NSH's own emulator.
    #[prop(default)]
    pub ghostty: Prop<bool>,
}

/// The events of a [`Shell`].
#[derive(Debug, Clone, PartialEq, Event)]
pub enum ShellEvent {
    /// The program exited.
    Exit,
}

struct Pty {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    _child: Box<dyn Child + Send + Sync>,
}

/// 計測値。キー入力→PTYからの最初の出力までの往復と、連続出力の速度。
#[derive(Default)]
struct Stats {
    key_at: Option<Instant>,
    rtt_last_ms: f64,
    rtt_sum_ms: f64,
    rtt_count: u32,
    burst_start: Option<Instant>,
    burst_last: Option<Instant>,
    burst_bytes: usize,
    burst_write_ms: f64,
}

/// A terminal connected to a pseudo-terminal running `program`.
#[component]
pub fn Shell(props: ShellProps, cx: Scope<ShellEvent>) -> impl IntoElement {
    let use_ghostty = props.ghostty.get();
    if use_ghostty {
        provide_context(TerminalEmulatorFactory::new(|size, scrollback| {
            Box::new(ghostty_emu::GhosttyEmulator::new(size, scrollback))
        }));
    }
    let engine = if use_ghostty { "libghostty-vt" } else { "nsh vt" };
    let term_ref = component_ref::<Terminal>();
    let pty: Rc<RefCell<Option<Pty>>> = Rc::new(RefCell::new(None));
    let stats = Rc::new(RefCell::new(Stats::default()));
    let info = signal(String::from("waiting for layout"));

    let start = {
        let pty = pty.clone();
        let stats = stats.clone();
        let term_ref = term_ref.clone();
        move |cols: u16, rows: u16| {
            let system = NativePtySystem::default();
            let pair = match system.openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }) {
                Ok(p) => p,
                Err(e) => {
                    info.set(format!("openpty failed: {e}"));
                    return;
                }
            };
            let program = props.program.get().map(|s| s.to_string()).unwrap_or_else(|| "powershell.exe".into());
            let mut cmd = CommandBuilder::new(&program);
            cmd.env("TERM", "xterm-256color");
            let child = match pair.slave.spawn_command(cmd) {
                Ok(c) => c,
                Err(e) => {
                    info.set(format!("spawn failed: {e}"));
                    return;
                }
            };
            drop(pair.slave);
            let mut reader = pair.master.try_clone_reader().expect("reader");
            let writer = pair.master.take_writer().expect("writer");
            *pty.borrow_mut() = Some(Pty { master: pair.master, writer, _child: child });

            // ConPTYの読み取りはブロッキングなのでOSスレッドで回し、エンジンスレッドへチャネルで渡す
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Vec<u8>>();
            std::thread::spawn(move || {
                let mut buf = vec![0u8; 64 * 1024];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            if tx.send(buf[..n].to_vec()).is_err() {
                                break;
                            }
                        }
                    }
                }
            });

            let stats = stats.clone();
            let term_ref = term_ref.clone();
            spawn(async move {
                while let Some(first) = rx.recv().await {
                    // 溜まっている分をまとめて1回で流し込む
                    let mut chunk = first;
                    while let Ok(more) = rx.try_recv() {
                        chunk.extend_from_slice(&more);
                    }
                    let now = Instant::now();
                    let Some(api) = term_ref.api::<TerminalApi>() else { continue };
                    api.write_bytes(&chunk);
                    let write_ms = now.elapsed().as_secs_f64() * 1000.0;

                    let mut s = stats.borrow_mut();
                    if let Some(k) = s.key_at.take() {
                        let ms = (now - k).as_secs_f64() * 1000.0;
                        s.rtt_last_ms = ms;
                        s.rtt_sum_ms += ms;
                        s.rtt_count += 1;
                    }
                    let gap = s.burst_last.map(|t| (now - t).as_millis()).unwrap_or(u128::MAX);
                    if gap > 200 {
                        s.burst_start = Some(now);
                        s.burst_bytes = 0;
                        s.burst_write_ms = 0.0;
                    }
                    s.burst_last = Some(now);
                    s.burst_bytes += chunk.len();
                    s.burst_write_ms += write_ms;
                    let dur = (now - s.burst_start.unwrap()).as_secs_f64() * 1000.0;
                    let avg = if s.rtt_count > 0 { s.rtt_sum_ms / s.rtt_count as f64 } else { 0.0 };
                    info.set(format!(
                        "[{engine} lc={} maxline={} cy={}] key→pty echo:last {:.1}ms avg {:.1}ms (n={}) | burst {} KB in {:.0}ms, emulator write {:.0}ms",
                        ghostty_emu::DEBUG.with(|d| d.get().0),
                        ghostty_emu::DEBUG.with(|d| d.get().1),
                        ghostty_emu::DEBUG.with(|d| d.get().2),
                        s.rtt_last_ms,
                        avg,
                        s.rtt_count,
                        s.burst_bytes / 1024,
                        dur,
                        s.burst_write_ms,
                    ));
                }
                cx.emit(ShellEvent::Exit);
            });
        }
    };

    let on_data = {
        let pty = pty.clone();
        let stats = stats.clone();
        move |data: &SharedString| {
            stats.borrow_mut().key_at = Some(Instant::now());
            if let Some(p) = pty.borrow_mut().as_mut() {
                let _ = p.writer.write_all(data.as_bytes());
            }
        }
    };

    let on_resize = {
        let pty = pty.clone();
        move |e: &TerminalEvent| match e {
            TerminalEvent::Resize(cols, rows) => {
                let (cols, rows) = (*cols as u16, *rows as u16);
                let started = pty.borrow().is_some();
                if started {
                    if let Some(p) = pty.borrow().as_ref() {
                        let _ = p.master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 });
                    }
                } else {
                    // 実測サイズが分かってから起動する（niwatermと同じ理由: 起動直後のSIGWINCH取りこぼし対策）
                    start(cols, rows);
                }
            }
            _ => {}
        }
    };

    view()
        .flex_1()
        .gap_1()
        .child(text(move || info.get()).text_xs())
        .child(
            terminal()
                .component_ref(&term_ref)
                .font_family("Cascadia Mono")
                .font_size(Points(14.0))
                .line_height(Points(19.0))
                .scrollback(10000)
                .cursor_class("bg-foreground/60")
                .flex_1()
                .on_data(on_data)
                .on_resize(on_resize),
        )
}
