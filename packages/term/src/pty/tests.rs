//! 実際にPTYで子プロセスを動かすテスト。Unixは`sh`、Windowsは`cmd.exe`・`powershell.exe`を使う

use super::*;
use std::sync::mpsc;
use std::time::{Duration, Instant};

const TIMEOUT: Duration = Duration::from_secs(30);
const SIZE: PtySize = PtySize { cols: 80, rows: 24 };

fn command(argv: &[&str], cwd: Option<&Path>, extra: &[(&str, &str)]) -> PtyCommand {
    let argv: Vec<String> = argv.iter().map(|s| (*s).to_owned()).collect();
    let extra: Vec<(String, String)> = extra
        .iter()
        .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
        .collect();
    let ctx = EnvContext {
        windows: cfg!(windows),
        fallback_lang: None,
    };
    PtyCommand {
        env: build_env(std::env::vars_os(), &argv, "xterm-256color", &extra, &ctx),
        argv,
        cwd: cwd.map(Path::to_path_buf),
        size: SIZE,
    }
}

fn spawn(cmd: PtyCommand) -> (Pty, mpsc::Receiver<PtyEvent>) {
    let (tx, rx) = mpsc::channel();
    let pty = Pty::spawn(cmd, move |ev| {
        let _ = tx.send(ev);
    })
    .expect("spawn");
    (pty, rx)
}

/// 終了まで読み、出力全体と終了コードを返す。終了の後に出力が届かないことも確かめる
fn run_to_exit(rx: &mpsc::Receiver<PtyEvent>) -> (String, Option<i32>) {
    let mut out = Vec::new();
    let deadline = Instant::now() + TIMEOUT;
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        match rx.recv_timeout(left) {
            Ok(PtyEvent::Output(data)) => out.extend(data),
            Ok(PtyEvent::Exit(code)) => {
                assert!(
                    rx.recv_timeout(Duration::from_millis(200)).is_err(),
                    "an event arrived after Exit"
                );
                return (String::from_utf8_lossy(&out).into_owned(), code);
            }
            Err(_) => panic!(
                "no Exit within {TIMEOUT:?}; output so far: {:?}",
                String::from_utf8_lossy(&out)
            ),
        }
    }
}

/// needleが出力に現れるまで読む
fn wait_for(rx: &mpsc::Receiver<PtyEvent>, out: &mut Vec<u8>, needle: &str) {
    let deadline = Instant::now() + TIMEOUT;
    while !String::from_utf8_lossy(out).contains(needle) {
        let left = deadline.saturating_duration_since(Instant::now());
        match rx.recv_timeout(left) {
            Ok(PtyEvent::Output(data)) => out.extend(data),
            Ok(PtyEvent::Exit(code)) => panic!(
                "exited ({code:?}) before {needle:?}; output: {:?}",
                String::from_utf8_lossy(out)
            ),
            Err(_) => panic!(
                "{needle:?} did not appear; output: {:?}",
                String::from_utf8_lossy(out)
            ),
        }
    }
}

/// 終了まで待ち、終了コードだけ返す
fn wait_exit(rx: &mpsc::Receiver<PtyEvent>) -> Option<i32> {
    run_to_exit(rx).1
}

#[cfg(unix)]
mod cmds {
    pub const PRINT_AND_EXIT: &[&str] = &["sh", "-c", "printf 'hello from pty'; exit 3"];
    pub const PRINT_ENV: &[&str] = &["sh", "-c", "printf '[%s][%s]' \"$NIWA_PTY_TEST\" \"$TERM\""];
    pub const PRINT_CWD: &[&str] = &["sh", "-c", "pwd"];
    pub const READ_THEN_SIZE: &[&str] = &["sh", "-c", "read x; printf 'SIZE=%s' \"$(stty size)\""];
    pub const SHELL: &[&str] = &["sh"];
    pub const ENTER: &str = "\r";
    pub fn size_text(cols: u16, rows: u16) -> String {
        format!("SIZE={rows} {cols}")
    }
}

#[cfg(windows)]
mod cmds {
    pub const PRINT_AND_EXIT: &[&str] = &["cmd.exe", "/c", "echo hello from pty& exit /b 3"];
    pub const PRINT_ENV: &[&str] = &["cmd.exe", "/c", "echo [%NIWA_PTY_TEST%][%TERM%]"];
    pub const PRINT_CWD: &[&str] = &["cmd.exe", "/c", "cd"];
    pub const READ_THEN_SIZE: &[&str] = &[
        "powershell.exe",
        "-NoProfile",
        "-Command",
        "$null = [Console]::ReadLine(); 'SIZE=' + [Console]::WindowWidth + 'x' + [Console]::WindowHeight",
    ];
    pub const SHELL: &[&str] = &["cmd.exe"];
    pub const ENTER: &str = "\r";
    pub fn size_text(cols: u16, rows: u16) -> String {
        format!("SIZE={cols}x{rows}")
    }
}

#[test]
fn runs_command_and_reports_exit_after_its_output() {
    let (_pty, rx) = spawn(command(cmds::PRINT_AND_EXIT, None, &[]));
    let (out, code) = run_to_exit(&rx);
    assert!(out.contains("hello from pty"), "{out:?}");
    assert_eq!(code, Some(3));
}

#[test]
fn passes_env_to_child() {
    let (_pty, rx) = spawn(command(cmds::PRINT_ENV, None, &[("NIWA_PTY_TEST", "abc")]));
    let (out, _) = run_to_exit(&rx);
    assert!(out.contains("[abc][xterm-256color]"), "{out:?}");
}

#[test]
fn falls_back_to_home_when_cwd_is_missing() {
    let missing = std::env::temp_dir().join("niwaterm-pty-test-missing-dir");
    let (_pty, rx) = spawn(command(cmds::PRINT_CWD, Some(&missing), &[]));
    let (out, code) = run_to_exit(&rx);
    assert_eq!(code, Some(0));
    let home = std::env::home_dir().unwrap();
    assert!(out.contains(&*home.to_string_lossy()), "{out:?}");
}

#[test]
fn child_sees_size_after_resize() {
    let (pty, rx) = spawn(command(cmds::READ_THEN_SIZE, None, &[]));
    pty.resize(PtySize {
        cols: 100,
        rows: 30,
    })
    .unwrap();
    pty.write(cmds::ENTER.as_bytes());
    let mut out = Vec::new();
    wait_for(&rx, &mut out, &cmds::size_text(100, 30));
    wait_exit(&rx);
}

#[test]
fn rejects_zero_size() {
    let mut cmd = command(cmds::SHELL, None, &[]);
    cmd.size = PtySize { cols: 0, rows: 24 };
    assert!(Pty::spawn(cmd, |_| {}).is_err());
}

/// 起動と破棄を繰り返しても落ちず、破棄した全部の終了が届く。破棄はコマンドの書き込み直後・
/// 起動直後の両方で行う（出力が終了の後へ遅れて届いても受け手へ漏れないことは`run_to_exit`が見る）
#[test]
fn spawn_and_drop_repeatedly() {
    let mut receivers = Vec::new();
    for i in 0..20 {
        let (pty, rx) = spawn(command(cmds::SHELL, None, &[]));
        if i % 2 == 0 {
            pty.write(format!("echo round {i}{}", cmds::ENTER).as_bytes());
        }
        drop(pty);
        receivers.push(rx);
    }
    for rx in &receivers {
        wait_exit(rx);
    }
}

#[test]
fn write_after_exit_is_ignored() {
    let (pty, rx) = spawn(command(cmds::PRINT_AND_EXIT, None, &[]));
    wait_exit(&rx);
    pty.write(b"ignored");
    pty.resize(PtySize { cols: 10, rows: 5 }).unwrap();
    pty.kill();
}

#[cfg(unix)]
#[test]
fn pty_is_the_controlling_terminal() {
    let script = r#"[ "$(ps -o tty= -p $$ | tr -d ' ')" = "$(tty | sed 's,^/dev/,,')" ] && echo CTTY_OK || echo CTTY_NG"#;
    let (_pty, rx) = spawn(command(&["sh", "-c", script], None, &[]));
    let (out, _) = run_to_exit(&rx);
    assert!(out.contains("CTTY_OK"), "{out:?}");
}

/// Ctrl+Cの0x03は端末の行規律がSIGINTへ変えて、フォアグラウンドのジョブへ届ける。
/// 打ったコマンド行も端末のエコーで出力に混ざるので、目印は引用符で割って出力とだけ一致させる
#[cfg(unix)]
#[test]
fn ctrl_c_interrupts_foreground_job() {
    let (pty, rx) = spawn(command(&["sh"], None, &[]));
    pty.write(b"sleep 30; echo NOT_\"\"INTERRUPTED\r");
    std::thread::sleep(Duration::from_millis(500));
    pty.write(b"\x03");
    pty.write(b"echo AFTER_\"\"INTR\r");
    let mut out = Vec::new();
    wait_for(&rx, &mut out, "AFTER_INTR\r\n");
    assert!(!String::from_utf8_lossy(&out).contains("NOT_INTERRUPTED\r\n"));
}

/// 破棄でシェルのフォアグラウンドのジョブも終わり、出力側が閉じる（待ちきれずに諦めるのではない）
#[cfg(unix)]
#[test]
fn kill_stops_foreground_job() {
    let (pty, rx) = spawn(command(&["sh"], None, &[]));
    pty.write(b"sleep 30\r");
    std::thread::sleep(Duration::from_millis(500));
    let started = Instant::now();
    pty.kill();
    wait_exit(&rx);
    assert!(started.elapsed() < DRAIN_TIMEOUT, "{:?}", started.elapsed());
}

/// 明示的な`kill`の後に破棄しても（タブを閉じたときの流れ）、対話bashの背景ジョブまで終わる。
/// 取り残されるかはbashが終わる時機次第なので、何度か繰り返す。子は自分で目印を出してから
/// sleepへexecするので、目印が見えた時点で子のシグナルの設定はbashのものから外れている
#[cfg(unix)]
#[test]
fn kill_then_drop_stops_background_job_of_interactive_bash() {
    for _ in 0..10 {
        let (pty, rx) = spawn(command(&["/bin/bash", "--norc", "-i"], None, &[]));
        pty.write(
            b"sh -c 'echo CHILD_\"\"READY; exec sleep 300' & echo \"PID\"\"=[${!}]\"; wait\r",
        );
        let mut out = Vec::new();
        wait_for(&rx, &mut out, "CHILD_READY");
        wait_for(&rx, &mut out, "PID=[");
        let text = String::from_utf8_lossy(&out).into_owned();
        let rest = &text[text.rfind("PID=[").unwrap() + "PID=[".len()..];
        let child: libc::pid_t = rest[..rest.find(']').unwrap()].parse().unwrap();

        pty.kill();
        drop(pty);
        wait_exit(&rx);

        let deadline = Instant::now() + Duration::from_secs(5);
        while unsafe { libc::kill(child, 0) } == 0 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        let alive = unsafe { libc::kill(child, 0) } == 0;
        if alive {
            unsafe { libc::kill(child, libc::SIGKILL) };
        }
        assert!(!alive, "background job {child} survived");
    }
}

/// SIGHUPを無視するプロセスも、別のプロセスグループの背景ジョブも、猶予の後にセッションごと止まる
#[cfg(unix)]
#[test]
fn kill_escalates_to_sigkill_for_processes_ignoring_sighup() {
    let (pty, rx) = spawn(command(&["sh"], None, &[]));
    pty.write(b"trap '' HUP; sleep 300 & echo \"PID\"\"=[$$]\"; sleep 300\r");
    let mut out = Vec::new();
    wait_for(&rx, &mut out, "PID=[");
    let shell = pty.pid() as libc::pid_t;
    std::thread::sleep(Duration::from_millis(300));
    pty.kill();
    let deadline = Instant::now() + KILL_GRACE + Duration::from_secs(5);
    while session_alive(shell) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    let survivors = session_members(shell);
    for pid in &survivors {
        unsafe { libc::kill(*pid, libc::SIGKILL) };
    }
    assert!(
        survivors.is_empty(),
        "session {shell} survived: {survivors:?}"
    );
    wait_exit(&rx);
}

#[cfg(windows)]
#[test]
fn uses_bundled_conpty() {
    assert!(
        matches!(conpty_source(), Ok(ConptySource::Bundled(_))),
        "{:?}: run `mise run fetch:conpty` to fetch conpty.dll and OpenConsole.exe",
        conpty_source()
    );
}

/// 同梱のConPTYは子が出したOSC 133とkittyのAPCを手を加えずに流す。OS標準のConPTYでは
/// OSCの位置がずれ、APCは捨てられる（ADR 0009）
#[cfg(windows)]
#[test]
fn bundled_conpty_passes_osc133_and_apc_through() {
    let script = "[Console]::Out.Write([char]27 + ']133;A' + [char]7 + 'PROMPT' + [char]27 + '_Gi=31,a=q;AAAA' + [char]27 + '\\' + 'END'); [Console]::Out.Flush()";
    let (_pty, rx) = spawn(command(
        &["powershell.exe", "-NoProfile", "-Command", script],
        None,
        &[],
    ));
    let (out, _) = run_to_exit(&rx);
    assert!(out.contains("\x1b]133;A\x07PROMPT"), "{out:?}");
    assert!(out.contains("\x1b_Gi=31,a=q;AAAA\x1b\\END"), "{out:?}");
}

#[test]
fn cwd_fallback_only_retries_with_given_cwd() {
    let home = Path::new("/home");
    let mut tried = Vec::new();
    let r: io::Result<()> = spawn_with_cwd_fallback(Some(Path::new("/x")), home, |cwd| {
        tried.push(cwd.to_path_buf());
        Err(io::Error::other("fail"))
    });
    assert!(r.is_err());
    assert_eq!(tried, [PathBuf::from("/x"), PathBuf::from("/home")]);

    let mut tried = Vec::new();
    let _ = spawn_with_cwd_fallback::<()>(None, home, |cwd| {
        tried.push(cwd.to_path_buf());
        Err(io::Error::other("fail"))
    });
    assert_eq!(tried, [PathBuf::from("/home")]);
}
