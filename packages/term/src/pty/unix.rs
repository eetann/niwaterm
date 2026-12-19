//! macOS（とテスト用のLinux）のPTY。openptyで作り、子をPTYのセッションリーダーにして
//! PTYを制御端末に設定してから起動する

use super::{EventSink, PtyCommand, PtySize, Spawned, finish, spawn_reader};
use std::fs::File;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

pub struct Handle {
    master: OwnedFd,
    pid: libc::pid_t,
    /// 終了待ちスレッドが子を回収した。回収後のpidは別のプロセスに再利用されうるため、
    /// 以降はシグナルを送らない
    reaped: Arc<AtomicBool>,
    /// SIGHUPを送った。2発目を送らないために持つ
    hung_up: AtomicBool,
}

fn winsize(size: PtySize) -> libc::winsize {
    libc::winsize {
        ws_row: size.rows,
        ws_col: size.cols,
        ws_xpixel: 0,
        ws_ypixel: 0,
    }
}

fn openpty(size: PtySize) -> io::Result<(OwnedFd, OwnedFd)> {
    let mut master = -1;
    let mut slave = -1;
    let mut ws = winsize(size);
    let r = unsafe {
        libc::openpty(
            &mut master,
            &mut slave,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            // macOSのlibcは`*mut winsize`、Linuxは`*const winsize`を取る。生ポインタなら
            // 両方へそのまま渡せる（`&mut`だとLinuxでclippyのunnecessary_mut_passedに掛かる）
            &raw mut ws,
        )
    };
    if r != 0 {
        return Err(io::Error::last_os_error());
    }
    let (master, slave) = unsafe { (OwnedFd::from_raw_fd(master), OwnedFd::from_raw_fd(slave)) };
    // 以降に起動する別のタブの子へ、このPTYのfdを漏らさない
    set_cloexec(&master)?;
    set_cloexec(&slave)?;
    Ok((master, slave))
}

fn set_cloexec(fd: &OwnedFd) -> io::Result<()> {
    let raw = fd.as_raw_fd();
    let flags = unsafe { libc::fcntl(raw, libc::F_GETFD) };
    if flags == -1 || unsafe { libc::fcntl(raw, libc::F_SETFD, flags | libc::FD_CLOEXEC) } == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(super) fn spawn(command: &PtyCommand, cwd: &Path, sink: EventSink) -> io::Result<Spawned> {
    let (master, slave) = openpty(command.size)?;

    let mut cmd = Command::new(&command.argv[0]);
    cmd.args(&command.argv[1..])
        .env_clear()
        .envs(command.env.iter().map(|(k, v)| (k, v)))
        .current_dir(cwd)
        .stdin(Stdio::from(slave.try_clone()?))
        .stdout(Stdio::from(slave.try_clone()?))
        .stderr(Stdio::from(slave));
    // 子を新しいセッションのリーダーにし、標準入力（＝PTYの子側）を制御端末にする。これが無いと、
    // 端末から起動したniwatermの子は起動元のttyを制御端末として引き継ぎ、/dev/ttyを開くfzf等が
    // SIGTTIN/SIGTTOUで止まる。制御端末になっていれば、リサイズ時のSIGWINCHもkernelが
    // フォアグラウンドのジョブへ配る
    unsafe {
        cmd.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(io::Error::last_os_error());
            }
            if libc::ioctl(0, libc::TIOCSCTTY as _, 0) == -1 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut child = cmd.spawn()?;
    // cmdが持つ子側のfdを閉じる。親に残すと、子が終わってもマスターの読み取りがEOFにならない
    drop(cmd);
    let pid = child.id() as libc::pid_t;

    let reader = File::from(master.try_clone()?);
    let writer = File::from(master.try_clone()?);
    let reader_done = spawn_reader(reader, sink.clone());

    let reaped = Arc::new(AtomicBool::new(false));
    {
        let reaped = reaped.clone();
        std::thread::Builder::new()
            .name("pty-wait".into())
            .spawn(move || {
                let code = match child.wait() {
                    Ok(status) => status.code(),
                    Err(_) => None,
                };
                reaped.store(true, Ordering::SeqCst);
                finish(&sink, &reader_done, code);
            })?;
    }

    Ok(Spawned {
        pid: pid as u32,
        writer,
        handle: Handle {
            master,
            pid,
            reaped,
            hung_up: AtomicBool::new(false),
        },
    })
}

impl Handle {
    pub(super) fn resize(&self, size: PtySize) -> io::Result<()> {
        let ws = winsize(size);
        if unsafe { libc::ioctl(self.master.as_raw_fd(), libc::TIOCSWINSZ as _, &ws) } == -1 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// 端末を閉じたときと同じくSIGHUPで終わらせる。対話シェルはSIGTERMを無視するが、SIGHUPでは
    /// 自分のジョブへHUPを配ってから終わる。マスターは読み取りスレッドも握っているので、
    /// 閉じるだけではkernelがSIGHUPを送らない。
    ///
    /// 送るのは1回だけにする。bashはジョブへHUPを配っている最中に2発目のSIGHUPを受けると、
    /// 配り終える前に終わり、背景ジョブが残る（明示的な`kill`の後の破棄でまた呼ばれる）
    pub(super) fn kill(&self) {
        if self.reaped.load(Ordering::SeqCst) || self.hung_up.swap(true, Ordering::SeqCst) {
            return;
        }
        unsafe {
            // シェルの裏で動いているジョブ（フォアグラウンドのプロセスグループ）にも直接送る。
            // シェルがジョブを動かしている最中でも確実に止めるため
            let fg = libc::tcgetpgrp(self.master.as_raw_fd());
            if fg > 0 && fg != self.pid {
                libc::kill(-fg, libc::SIGHUP);
            }
            libc::kill(-self.pid, libc::SIGHUP);
        }
    }
}
