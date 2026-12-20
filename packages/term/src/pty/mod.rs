//! シェルを疑似端末（PTY）で動かす層。読み書きはRustのスレッドで行い、出力と終了は
//! 呼び出し側のコールバックへ渡す（QuickJSにはバイト列を通さない）。
//!
//! - Windows: 同梱した新しいConPTY（conpty.dll＋OpenConsole.exe）をこのプロセスへ直接読み込む（ADR 0009）。
//!   見つからないときはOS標準のConPTY（kernel32）へ落とす
//! - macOS: openptyで作ったPTYを子の制御端末にしてから起動する
//!   （docs/known-issues/macos-pty-child-controlling-terminal.md）
//!
//! 起動時のサイズは必須にしている。実測サイズが分かる前に仮のサイズで起動すると、
//! 直後のSIGWINCHを取りこぼしたTUIが誤ったサイズのまま固着するため、呼び出し側は
//! 描画先の大きさが決まってから[`Pty::spawn`]を呼ぶ

mod env;
#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod windows;

#[cfg(unix)]
use unix as sys;
#[cfg(windows)]
use windows as sys;

pub use env::{EnvContext, build_env, lang_from_apple_locale, process_env_context, shell_command};
#[cfg(unix)]
pub use unix::{
    KILL_GRACE, kill_sessions_after, process_alive, session_alive, session_members,
    terminate_sessions,
};
#[cfg(windows)]
pub use windows::{ConptySource, conpty_source};

use std::ffi::OsString;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PtySize {
    pub cols: u16,
    pub rows: u16,
}

/// PTYで起動するコマンド
#[derive(Clone, Debug)]
pub struct PtyCommand {
    /// 先頭が実行ファイル。Windowsでは連結して1つのコマンドラインにする
    pub argv: Vec<String>,
    /// 無いとき・存在しないときはホームディレクトリで起動する
    pub cwd: Option<PathBuf>,
    /// 子へ渡す環境変数の全体（親の環境は引き継がない）。普通は[`build_env`]で作る
    pub env: Vec<(OsString, OsString)>,
    pub size: PtySize,
}

#[derive(Debug, PartialEq, Eq)]
pub enum PtyEvent {
    Output(Vec<u8>),
    /// 子の終了。シグナル等で終了コードを持たずに終わったときはNone。
    /// 終了直前の出力を流しきってから1回だけ届き、以降に`Output`は届かない
    Exit(Option<i32>),
}

type Callback = Box<dyn FnMut(PtyEvent) + Send>;

/// 読み取りスレッドと終了待ちスレッドから呼ばれるコールバックの受け口。
/// 終了を伝えた後は捨て、遅れて来た出力が受け手へ届かないようにする
#[derive(Clone)]
struct EventSink(Arc<Mutex<Option<Callback>>>);

impl EventSink {
    fn new(callback: Callback) -> Self {
        Self(Arc::new(Mutex::new(Some(callback))))
    }

    fn output(&self, data: Vec<u8>) {
        if let Some(cb) = self.0.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            cb(PtyEvent::Output(data));
        }
    }

    fn exit(&self, code: Option<i32>) {
        let taken = self.0.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(mut cb) = taken {
            cb(PtyEvent::Exit(code));
        }
    }
}

/// 子が終わってから、残った出力を読み切るまで待つ上限。子の孫がPTYを握ったまま残ると
/// 出力側が閉じないため、待ちきれなかったら終了を伝える
const DRAIN_TIMEOUT: Duration = Duration::from_secs(3);

/// PTYの出力を読み、EOFかエラーで抜ける。抜けたこと（`done`のdrop）を終了待ちスレッドへ伝える
fn spawn_reader(mut reader: impl Read + Send + 'static, sink: EventSink) -> mpsc::Receiver<()> {
    let (done, done_rx) = mpsc::channel::<()>();
    std::thread::Builder::new()
        .name("pty-reader".into())
        .spawn(move || {
            let _done = done;
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => sink.output(buf[..n].to_vec()),
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    // macOS・LinuxはPTYの子側が全部閉じるとEIOを返す。WindowsはパイプのBrokenPipe
                    Err(_) => break,
                }
            }
        })
        .expect("failed to spawn pty reader thread");
    done_rx
}

/// 子の終了後、出力を流しきってから終了を伝える
fn finish(sink: &EventSink, reader_done: &mpsc::Receiver<()>, code: Option<i32>) {
    let _ = reader_done.recv_timeout(DRAIN_TIMEOUT);
    sink.exit(code);
}

/// PTYへの書き込みを別スレッドで行う。子が入力を読まない間に大きな貼り付けをすると
/// 書き込みがブロックするため、呼び出し側（UIのスレッド）を止めない
fn spawn_writer(mut writer: impl Write + Send + 'static) -> mpsc::Sender<Vec<u8>> {
    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    std::thread::Builder::new()
        .name("pty-writer".into())
        .spawn(move || {
            for data in rx {
                if writer
                    .write_all(&data)
                    .and_then(|_| writer.flush())
                    .is_err()
                {
                    break;
                }
            }
        })
        .expect("failed to spawn pty writer thread");
    tx
}

pub struct Pty {
    pid: u32,
    input: mpsc::Sender<Vec<u8>>,
    inner: sys::Handle,
}

impl Pty {
    /// commandをPTYで起動する。on_eventは読み取り・終了待ちのスレッドから呼ばれるので、
    /// 受け手のスレッドへ渡すだけにして重い処理をしない
    pub fn spawn(
        command: PtyCommand,
        on_event: impl FnMut(PtyEvent) + Send + 'static,
    ) -> io::Result<Pty> {
        if command.argv.is_empty() {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "argv is empty"));
        }
        if command.size.cols == 0 || command.size.rows == 0 {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "size is zero"));
        }
        let sink = EventSink::new(Box::new(on_event));
        let home = std::env::home_dir().unwrap_or_else(|| PathBuf::from("."));
        let spawned = spawn_with_cwd_fallback(command.cwd.as_deref(), &home, |cwd| {
            sys::spawn(&command, cwd, sink.clone())
        })?;
        Ok(Pty {
            pid: spawned.pid,
            input: spawn_writer(spawned.writer),
            inner: spawned.handle,
        })
    }

    /// 最初に起動したプロセス（シェル）のプロセスID
    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// 子の入力へ書く。子が終わった後の書き込みは捨てる
    pub fn write(&self, data: &[u8]) {
        if !data.is_empty() {
            let _ = self.input.send(data.to_vec());
        }
    }

    /// PTYのサイズを変える。シェルへSIGWINCHを直接送らない。PTYが制御端末なら、kernelが
    /// フォアグラウンドのプロセスグループへ配る。シェルへ送ると、ジョブ実行中のzshが端末を奪い
    /// nvim等を停止させる（docs/known-issues/pty-resize-sigwinch-to-shell-suspends-foreground-job.md）
    pub fn resize(&self, size: PtySize) -> io::Result<()> {
        if size.cols == 0 || size.rows == 0 {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "size is zero"));
        }
        self.inner.resize(size)
    }

    /// 子を終わらせる。終了はコールバックの`Exit`で届く
    pub fn kill(&self) {
        self.inner.kill();
    }
}

impl Drop for Pty {
    fn drop(&mut self) {
        self.inner.kill();
    }
}

/// 各OSの起動処理が返すもの
struct Spawned {
    pid: u32,
    /// 子の入力へつながる書き込み口（macOSはPTYのマスター、Windowsは疑似コンソールの入力パイプ）
    writer: std::fs::File,
    handle: sys::Handle,
}

/// cwdで起動し、失敗したらホームディレクトリでやり直す。起動の失敗からはcwdが原因か
/// 実行ファイルが原因かを見分けられないため、cwdを指定していたときだけcwdを疑う
/// （WSL側のCLIから渡されたパスがWindows側に無い、など）
fn spawn_with_cwd_fallback<T>(
    cwd: Option<&Path>,
    home: &Path,
    mut spawn: impl FnMut(&Path) -> io::Result<T>,
) -> io::Result<T> {
    let Some(cwd) = cwd else {
        return spawn(home);
    };
    match spawn(cwd) {
        Ok(v) => Ok(v),
        Err(e) if cwd != home => {
            eprintln!(
                "[pty] failed to spawn in {}, falling back to home: {e}",
                cwd.display()
            );
            spawn(home)
        }
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests;
