//! 状態ディレクトリへ書く、サーバーのpidと端末のシェルのpidの記録（`server-processes.json`）。
//! Unixではシェルのpidがそのままセッションの番号になり、シェルの子孫（背景ジョブを含む）は同じセッションに入る。
//!
//! サーバーが落ちると、Unixでは端末のプロセスを道連れにする仕組みが無い（PTYのマスターが閉じて
//! SIGHUPは届くが、無視するものは残る）。次に起動したサーバー（[`reap_leftovers`]）と`niwa server kill`
//! （apps/cli/src/server-control.ts、同じ形を読む）が、この記録をもとに残りを止める。
//! WindowsはシェルをJob Object（`KILL_ON_JOB_CLOSE`）に入れているので、サーバーと一緒に終わる

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

use serde_json::{Value, json};

use crate::state_file;

pub use niwaterm_protocol::paths::PROCESS_RECORD_FILE as FILE;

pub struct ProcessRecord {
    dir: Option<PathBuf>,
    pid: u32,
    /// 端末の番号から、そのシェルのpid
    terminals: BTreeMap<String, u32>,
}

impl ProcessRecord {
    /// 状態ディレクトリが無ければ何も書かない
    pub fn new(dir: Option<PathBuf>) -> Self {
        let record = Self {
            dir,
            pid: std::process::id(),
            terminals: BTreeMap::new(),
        };
        record.save();
        record
    }

    pub fn add(&mut self, terminal: &str, pid: u32) {
        self.terminals.insert(terminal.to_owned(), pid);
        self.save();
    }

    pub fn remove(&mut self, terminal: &str) {
        if self.terminals.remove(terminal).is_some() {
            self.save();
        }
    }

    /// 動かしている端末のシェルのpid
    pub fn sessions(&self) -> Vec<u32> {
        self.terminals.values().copied().collect()
    }

    /// 止まり終えたら消す
    pub fn clear(&self) {
        if let Some(dir) = &self.dir {
            let _ = std::fs::remove_file(dir.join(FILE));
        }
    }

    fn save(&self) {
        let Some(dir) = &self.dir else {
            return;
        };
        let text = to_json(self.pid, &self.sessions()).to_string();
        if let Err(e) = state_file::write(dir, FILE, &text) {
            eprintln!("[niwaterm-server] cannot write {FILE}: {e}");
        }
    }
}

fn to_json(pid: u32, sessions: &[u32]) -> Value {
    json!({ "pid": pid, "sessions": sessions })
}

/// 記録から読んだ前のサーバー
#[derive(Debug, PartialEq, Eq)]
pub struct Previous {
    pub pid: u32,
    pub sessions: Vec<u32>,
}

pub fn parse(text: &str) -> Option<Previous> {
    let v: Value = serde_json::from_str(text).ok()?;
    let pid = u32::try_from(v["pid"].as_u64()?).ok()?;
    let sessions = v["sessions"]
        .as_array()?
        .iter()
        .filter_map(|g| u32::try_from(g.as_u64()?).ok())
        .collect();
    Some(Previous { pid, sessions })
}

/// 前に動いていたサーバーが落ちて残した端末のプロセスを止める。前のサーバーがまだ居るなら触らない。
/// 止め終わるのは待たない（猶予の後のSIGKILLは別のスレッドで送る）
pub fn reap_leftovers(dir: &Path) {
    let Ok(Some(text)) = state_file::read(dir, FILE) else {
        return;
    };
    let Some(previous) = parse(&text) else {
        return;
    };
    reap(&previous);
}

#[cfg(unix)]
fn reap(previous: &Previous) {
    use niwaterm_term::pty;
    let Ok(server) = libc_pid(previous.pid) else {
        return;
    };
    if server as u32 == std::process::id() || pty::process_alive(server) {
        return;
    }
    let sessions: Vec<_> = previous
        .sessions
        .iter()
        .filter_map(|s| libc_pid(*s).ok())
        .filter(|s| pty::session_alive(*s))
        .collect();
    if sessions.is_empty() {
        return;
    }
    eprintln!("[niwaterm-server] stopping processes left by the previous server: {sessions:?}");
    let _ = std::thread::Builder::new()
        .name("reap-leftovers".into())
        .spawn(move || pty::terminate_sessions(&sessions, pty::KILL_GRACE));
}

#[cfg(unix)]
fn libc_pid(pid: u32) -> Result<i32, std::num::TryFromIntError> {
    i32::try_from(pid)
}

#[cfg(windows)]
fn reap(_previous: &Previous) {}

/// サーバーが止まるとき、端末のシェルのセッションが終わるのを猶予まで待ち、残りを止める。
/// シェルへのSIGHUPは端末を閉じたときに送っている
#[cfg(unix)]
pub fn finish_sessions(sessions: &[u32]) {
    use niwaterm_term::pty;
    let sessions: Vec<_> = sessions.iter().filter_map(|s| libc_pid(*s).ok()).collect();
    pty::kill_sessions_after(&sessions, pty::KILL_GRACE);
}

#[cfg(windows)]
pub fn finish_sessions(_sessions: &[u32]) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_what_it_writes() {
        let text = to_json(10, &[20, 30]).to_string();
        assert_eq!(
            parse(&text),
            Some(Previous {
                pid: 10,
                sessions: vec![20, 30]
            })
        );
        assert_eq!(parse("{}"), None);
        assert_eq!(parse("not json"), None);
    }

    #[cfg(unix)]
    #[test]
    fn reaps_session_leaders_left_by_a_dead_server() {
        use std::os::unix::process::CommandExt;
        let dir = std::env::temp_dir().join(format!("niwa-reap-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // 落ちたサーバーが残したシェルの代わり（自分のセッションのリーダーで、SIGHUPもSIGTERMも無視する）
        let mut child = unsafe {
            std::process::Command::new("sh")
                .args([
                    "-c",
                    "trap '' HUP TERM; echo ready; while :; do sleep 1; done",
                ])
                .stdout(std::process::Stdio::piped())
                .pre_exec(|| {
                    libc::setsid();
                    Ok(())
                })
                .spawn()
                .unwrap()
        };
        let leftover = child.id();
        // trapを張り終えるまで待つ。先にシグナルが届くとSIGTERMで終わってしまい、SIGKILLまで確かめられない
        let mut ready = String::new();
        std::io::BufRead::read_line(
            &mut std::io::BufReader::new(child.stdout.take().unwrap()),
            &mut ready,
        )
        .unwrap();
        // 居ないサーバーのpid（自分の子を待ち終えたものは確実に居ない）
        let mut dead = std::process::Command::new("true").spawn().unwrap();
        let dead_pid = dead.id();
        dead.wait().unwrap();
        state_file::write(&dir, FILE, &to_json(dead_pid, &[leftover]).to_string()).unwrap();
        reap_leftovers(&dir);
        let deadline = std::time::Instant::now()
            + niwaterm_term::pty::KILL_GRACE
            + std::time::Duration::from_secs(5);
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break Some(status);
            }
            if std::time::Instant::now() > deadline {
                let _ = child.kill();
                break None;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        };
        let _ = std::fs::remove_dir_all(&dir);
        use std::os::unix::process::ExitStatusExt;
        assert_eq!(
            status.and_then(|s| s.signal()),
            Some(libc::SIGKILL),
            "leftover {leftover}"
        );
    }
}
