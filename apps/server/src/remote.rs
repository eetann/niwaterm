//! 別のPC・スマホから繋ぐための、tailnetのアドレスでの待ち受け（ADR 0013）。
//!
//! ホストPCに入れたTailscaleのアプリが持つtailnetのアドレス（100.x・fd7a:...）でだけ待ち受け、LANには開かない。
//! 繋いできた相手は、接続元のアドレスをホストのTailscaleのwhoisで引き、持ち主がホストと同じユーザーのときだけ
//! イベントループへ渡す。引けなければ通さない。
//!
//! 開くかどうかはホストごとに決めるので、端末間で共通の設定ファイルではなく、状態ディレクトリ
//! （アプリ名ごと）の[`STATE_FILE`]に覚える。サーバーを起動し直しても開いたままにする。
//! ポートは一度決めたら変えない。リモート側が覚えた番号と食い違うと繋がらなくなるため。

use std::{
    io::Write,
    net::{IpAddr, SocketAddr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use serde_json::{Value, json};

use crate::{
    frame::{self, CONTROL_CHANNEL},
    handshake::{self, Answer, ServerInfo},
    state_file, tailscale,
};

/// 開いていることと、決めたポートを覚えるファイル（状態ディレクトリの中）
pub const STATE_FILE: &str = "remote.json";

/// 開き直しを試す間隔。Tailscaleがまだ上がっていない・ポートが塞がっているときに使う
pub const RETRY: Duration = Duration::from_secs(30);

/// 待ち受けがやめるよう言われていないか見に行く間隔
const ACCEPT_POLL: Duration = Duration::from_millis(100);

/// 断る前にhelloを待つ上限
const HELLO_TIMEOUT: Duration = Duration::from_secs(5);

/// アプリ名ごとの既定のポート。wipとdailyを同じホストで同時に開けるよう分ける
pub fn default_port(app_variant: &str) -> u16 {
    match app_variant {
        "niwaterm-daily" => 47321,
        "niwaterm-wip" => 47322,
        _ => 47320,
    }
}

/// 覚えているポートと、開いているか。`open`の無い書き方は開いているものとして読む
fn load(dir: &Path) -> Option<(u16, bool)> {
    let text = state_file::read(dir, STATE_FILE).ok()??;
    let v: Value = serde_json::from_str(&text).ok()?;
    let port = v["port"]
        .as_u64()
        .and_then(|p| u16::try_from(p).ok())
        .filter(|p| *p != 0)?;
    Some((port, v["open"].as_bool().unwrap_or(true)))
}

/// 覚えているポートと、開いているかを書く
fn save(dir: &Path, port: u16, open: bool) {
    let text = json!({ "port": port, "open": open }).to_string();
    if let Err(e) = state_file::write(dir, STATE_FILE, &text) {
        eprintln!("[niwaterm-server] remote: {e}");
    }
}

/// 開いたアドレスとポート、確かめに使うホストの持ち主
pub struct Opened {
    pub port: u16,
    pub owner: u64,
    pub listeners: Vec<TcpListener>,
}

/// ホストのtailnetのアドレスで`port`を開く。`fallback`なら、塞がっていたときに空いている番号を選ぶ
pub fn open(port: u16, fallback: bool) -> Result<Opened, String> {
    let node = tailscale::host_node()?;
    let (port, listeners) = bind(&node.addresses, port, fallback)?;
    Ok(Opened {
        port,
        owner: node.user_id,
        listeners,
    })
}

/// `addresses`のどれでも同じ番号で待ち受ける（リモート側が1つの番号だけを覚えれば済むように）。
/// 1つ目のアドレスで番号を決め、残りは開けなかったものを飛ばす
fn bind(
    addresses: &[IpAddr],
    port: u16,
    fallback: bool,
) -> Result<(u16, Vec<TcpListener>), String> {
    let Some((first, rest)) = addresses.split_first() else {
        return Err("no tailnet address".into());
    };
    let listener = match TcpListener::bind(SocketAddr::new(*first, port)) {
        Ok(l) => l,
        Err(e) if fallback && e.kind() == std::io::ErrorKind::AddrInUse => {
            TcpListener::bind(SocketAddr::new(*first, 0)).map_err(|e| format!("{first}: {e}"))?
        }
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => {
            return Err(format!("port {port} is already in use on {first}"));
        }
        Err(e) => return Err(format!("cannot listen on {first}:{port}: {e}")),
    };
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let mut listeners = vec![listener];
    for ip in rest {
        match TcpListener::bind(SocketAddr::new(*ip, port)) {
            Ok(l) => listeners.push(l),
            Err(e) => eprintln!("[niwaterm-server] remote: cannot listen on {ip}:{port}: {e}"),
        }
    }
    Ok((port, listeners))
}

/// 開いている待ち受け。捨てると待ち受けのスレッドが止まる
struct Listening {
    addresses: Vec<SocketAddr>,
    stop: Arc<AtomicBool>,
}

impl Drop for Listening {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

/// 持ち主を確かめ終えた接続を受け取る
pub type Accept = Arc<dyn Fn(TcpStream) + Send + Sync>;

fn serve(opened: Opened, info: &ServerInfo, accept: &Accept) -> Listening {
    let stop = Arc::new(AtomicBool::new(false));
    let mut addresses = Vec::new();
    for listener in opened.listeners {
        let Ok(addr) = listener.local_addr() else {
            continue;
        };
        // やめるときにacceptから戻れるよう、待たずに返る形で見張る
        if let Err(e) = listener.set_nonblocking(true) {
            eprintln!("[niwaterm-server] remote: {addr}: {e}");
            continue;
        }
        let stop = stop.clone();
        let accept = accept.clone();
        let info = info.clone();
        let owner = opened.owner;
        let spawned = thread::Builder::new()
            .name("accept-tailnet".into())
            .spawn(move || accept_loop(&listener, owner, &stop, &info, &accept));
        match spawned {
            Ok(_) => addresses.push(addr),
            Err(e) => eprintln!("[niwaterm-server] remote: {addr}: {e}"),
        }
    }
    eprintln!(
        "[niwaterm-server] remote: listening on {}",
        addresses
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join(", ")
    );
    Listening { addresses, stop }
}

fn accept_loop(
    listener: &TcpListener,
    owner: u64,
    stop: &AtomicBool,
    info: &ServerInfo,
    accept: &Accept,
) {
    while !stop.load(Ordering::Relaxed) {
        let (stream, peer) = match listener.accept() {
            Ok(s) => s,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(ACCEPT_POLL);
                continue;
            }
            Err(e) => {
                eprintln!("[niwaterm-server] remote: accept failed: {e}");
                thread::sleep(ACCEPT_POLL);
                continue;
            }
        };
        // 受けた接続は待ち受けの「待たずに返る」を引き継ぐOSがある
        if let Err(e) = stream.set_nonblocking(false) {
            eprintln!("[niwaterm-server] remote: {peer}: {e}");
            continue;
        }
        let info = info.clone();
        let accept = accept.clone();
        // whoisはCLIを呼ぶので、待つ間ほかの接続を止めない
        let spawned = thread::Builder::new().name("whois".into()).spawn(move || {
            match verify(peer.ip(), owner) {
                Ok(()) => accept(stream),
                Err(message) => {
                    eprintln!("[niwaterm-server] remote: refused {peer}: {message}");
                    refuse(stream, &info, message);
                }
            }
        });
        if let Err(e) = spawned {
            eprintln!("[niwaterm-server] remote: {peer}: {e}");
        }
    }
}

/// 接続元`ip`の持ち主が、ホストの持ち主`owner`と同じか
fn verify(ip: IpAddr, owner: u64) -> Result<(), String> {
    let peer = tailscale::owner_of(ip)?;
    if peer == owner {
        Ok(())
    } else {
        Err(format!(
            "{ip} belongs to another Tailscale user than the host's"
        ))
    }
}

/// helloを読んでから、断る理由を返して切る。読まずに閉じると、Windowsは接続をリセットし、
/// 相手は理由を受け取る前に切られる
fn refuse(mut stream: TcpStream, info: &ServerInfo, message: String) {
    let _ = stream.set_read_timeout(Some(HELLO_TIMEOUT));
    let _ = frame::read(&mut stream);
    let Answer::Reject(reply) = handshake::reject(info, "auth", message) else {
        return;
    };
    let _ = stream.write_all(&frame::encode(
        CONTROL_CHANNEL,
        reply.to_string().as_bytes(),
    ));
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Both);
}

/// 開くのを試す頼み。結果は[`Remote::finish`]へ`attempt`と一緒に渡す
pub struct Attempt {
    pub attempt: u64,
    pub port: u16,
    pub fallback: bool,
}

/// 待ち受けの状態。イベントループのスレッドだけが触る
pub struct Remote {
    state_dir: Option<PathBuf>,
    default_port: u16,
    info: ServerInfo,
    accept: Accept,
    /// 開いているときに使うポート。閉じていればNone
    port: Option<u16>,
    /// 前に開いたポート。閉じても忘れず、次に開くときに使う。接続先として番号を覚えたクライアントが
    /// 開き直した後も同じアドレスで繋げるようにするため
    remembered: Option<u16>,
    listening: Option<Listening>,
    /// 最後に開けなかった理由
    error: Option<String>,
    /// 試している最中の番号。古い試みの結果は捨てる
    attempt: u64,
    opening: bool,
    retry_at: Option<Instant>,
    /// 開いた結果を待っている`server.remote.open`の呼び出し
    waiting: Vec<u64>,
}

impl Remote {
    pub fn new(
        state_dir: Option<PathBuf>,
        app_variant: &str,
        info: ServerInfo,
        accept: Accept,
    ) -> Self {
        let saved = state_dir.as_deref().and_then(load);
        Self {
            port: saved.filter(|(_, open)| *open).map(|(port, _)| port),
            remembered: saved.map(|(port, _)| port),
            state_dir,
            default_port: default_port(app_variant),
            info,
            accept,
            listening: None,
            error: None,
            attempt: 0,
            opening: false,
            retry_at: None,
            waiting: Vec::new(),
        }
    }

    /// 前に開いていたら、起動したときに開き直す
    pub fn resume(&mut self) -> Option<Attempt> {
        let port = self.port?;
        Some(self.start(port, false))
    }

    fn start(&mut self, port: u16, fallback: bool) -> Attempt {
        self.attempt += 1;
        self.opening = true;
        self.retry_at = None;
        Attempt {
            attempt: self.attempt,
            port,
            fallback,
        }
    }

    /// `server.remote.open`。`port`を指定されたらその番号で、無ければ前に開いた番号か既定の番号で開く。
    /// すぐ答えられれば答え（[`answer`]の形）を返し、試す必要があれば`id`を待たせて試す頼みを返す
    pub fn open(&mut self, id: u64, port: Option<u16>) -> Result<Value, Attempt> {
        if self.listening.is_some() && port.is_none_or(|p| Some(p) == self.port) {
            return Ok(self.answer(None));
        }
        self.waiting.push(id);
        let remembered = self.port.or(self.remembered);
        let fallback = port.is_none() && remembered.is_none();
        let port = port.or(remembered).unwrap_or(self.default_port);
        Err(self.start(port, fallback))
    }

    /// `server.remote.close`。閉じる。ポートは次に開くときのために覚えておく。tailnetから繋いでいる接続は呼び出し側が切る。
    /// 答えと、開くのを待っていた呼び出しへの答え`(id, 答え)`を返す
    pub fn close(&mut self) -> (Value, Vec<(u64, Value)>) {
        // 試している最中の結果は捨てる
        self.attempt += 1;
        self.opening = false;
        self.retry_at = None;
        self.listening = None;
        self.port = None;
        self.error = None;
        if let (Some(dir), Some(port)) = (&self.state_dir, self.remembered) {
            save(dir, port, false);
        }
        let cancelled = self.answer(Some("closed before it opened".into()));
        let waiting = self
            .waiting
            .drain(..)
            .map(|id| (id, cancelled.clone()))
            .collect();
        (self.answer(None), waiting)
    }

    /// `server.remote.show`
    pub fn show(&self) -> Value {
        self.answer(None)
    }

    /// 試した結果を受けて、待っていた呼び出しへの答え`(id, 答え)`を返す
    pub fn finish(&mut self, attempt: u64, result: Result<Opened, String>) -> Vec<(u64, Value)> {
        if attempt != self.attempt {
            // 閉じた・試し直した後に届いた古い結果。開いた待ち受けはここで捨てる
            return Vec::new();
        }
        self.opening = false;
        let answer = match result {
            Ok(opened) => {
                let port = opened.port;
                self.listening = Some(serve(opened, &self.info, &self.accept));
                self.port = Some(port);
                self.remembered = Some(port);
                self.error = None;
                if let Some(dir) = &self.state_dir {
                    save(dir, port, true);
                }
                self.answer(None)
            }
            Err(message) => {
                eprintln!("[niwaterm-server] remote: cannot open: {message}");
                // 前から開いていたなら、開けるまで試し続ける。初めて開こうとして開けなかったなら開かない
                if self.port.is_some() {
                    self.error = Some(message.clone());
                    self.retry_at = Some(Instant::now() + RETRY);
                }
                self.answer(Some(message))
            }
        };
        self.waiting
            .drain(..)
            .map(|id| (id, answer.clone()))
            .collect()
    }

    /// 開き直しを試す時刻
    pub fn retry_at(&self) -> Option<Instant> {
        self.retry_at
    }

    /// 開き直す時刻が来ていたら、試す頼みを返す
    pub fn retry_due(&mut self, now: Instant) -> Option<Attempt> {
        let port = self.port?;
        if self.retry_at.is_some_and(|at| at <= now) {
            Some(self.start(port, false))
        } else {
            None
        }
    }

    /// `server.remote.*`への答え（packages/protocol/src/remote.tsの`RemoteAnswer`）
    fn answer(&self, error: Option<String>) -> Value {
        let listening: Vec<String> = self
            .listening
            .iter()
            .flat_map(|l| &l.addresses)
            .map(ToString::to_string)
            .collect();
        json!({
            "error": error,
            "status": {
                "open": self.port.is_some(),
                "port": self.port.or(self.remembered),
                "defaultPort": self.default_port,
                "listening": listening,
                "opening": self.opening,
                "lastError": self.error,
            },
        })
    }
}

/// 試す頼みを別のスレッドで動かし、結果を`done`へ渡す。Tailscaleへの問い合わせでイベントループを止めない
pub fn run_attempt(
    attempt: Attempt,
    done: impl FnOnce(u64, Result<Opened, String>) + Send + 'static,
) {
    let id = attempt.attempt;
    let spawned = thread::Builder::new()
        .name("remote-open".into())
        .spawn(move || done(id, open(attempt.port, attempt.fallback)));
    if let Err(e) = spawned {
        eprintln!("[niwaterm-server] remote: cannot start opening: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    const LOCAL: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);

    #[test]
    fn variants_have_different_default_ports() {
        assert_ne!(default_port("niwaterm-daily"), default_port("niwaterm-wip"));
    }

    #[test]
    fn picks_a_free_port_only_when_allowed() {
        let taken = TcpListener::bind((LOCAL, 0)).unwrap();
        let port = taken.local_addr().unwrap().port();
        let err = bind(&[LOCAL], port, false).unwrap_err();
        assert!(err.contains("in use"), "{err}");
        let (picked, listeners) = bind(&[LOCAL], port, true).unwrap();
        assert_ne!(picked, port);
        assert_eq!(listeners.len(), 1);
    }

    fn remote(dir: &Path) -> Remote {
        Remote::new(
            Some(dir.to_owned()),
            "niwaterm-wip",
            ServerInfo {
                vt: "1".into(),
                server: "1".into(),
            },
            Arc::new(|_| {}),
        )
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("niwaterm-remote-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn opened(port: u16) -> Opened {
        let (port, listeners) = bind(&[LOCAL], port, true).unwrap();
        Opened {
            port,
            owner: 1,
            listeners,
        }
    }

    #[test]
    fn remembers_the_port_until_closed() {
        let dir = temp_dir("remember");
        let mut r = remote(&dir);
        assert!(r.resume().is_none());
        let Err(attempt) = r.open(1, None) else {
            panic!("expected an attempt");
        };
        assert_eq!(attempt.port, default_port("niwaterm-wip"));
        assert!(attempt.fallback);
        let answers = r.finish(attempt.attempt, Ok(opened(0)));
        assert_eq!(answers.len(), 1);
        let port = answers[0].1["status"]["port"].as_u64().unwrap() as u16;
        assert_eq!(answers[0].1["error"], Value::Null);

        // 起動し直しても同じ番号で、塞がっていても別の番号へは逃げない
        let mut again = remote(&dir);
        let attempt = again.resume().unwrap();
        assert_eq!(attempt.port, port);
        assert!(!attempt.fallback);
        drop(r);

        let (answer, _) = again.close();
        assert_eq!(answer["status"]["open"], false);
        assert!(remote(&dir).resume().is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_first_failure_does_not_open_but_a_later_one_retries() {
        let dir = temp_dir("retry");
        let mut r = remote(&dir);
        let Err(attempt) = r.open(1, None) else {
            panic!("expected an attempt");
        };
        let answers = r.finish(attempt.attempt, Err("Tailscale is not connected".into()));
        assert_eq!(answers[0].1["error"], "Tailscale is not connected");
        assert_eq!(answers[0].1["status"]["open"], false);
        assert!(r.retry_at().is_none());

        std::fs::write(dir.join(STATE_FILE), r#"{"port":47999}"#).unwrap();
        let mut r = remote(&dir);
        let attempt = r.resume().unwrap();
        assert!(r.finish(attempt.attempt, Err("down".into())).is_empty());
        assert_eq!(r.show()["status"]["lastError"], "down");
        let at = r.retry_at().unwrap();
        assert!(r.retry_due(at - Duration::from_secs(1)).is_none());
        assert_eq!(r.retry_due(at).unwrap().port, 47999);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn drops_results_of_stale_attempts() {
        let dir = temp_dir("stale");
        let mut r = remote(&dir);
        let Err(attempt) = r.open(1, None) else {
            panic!("expected an attempt");
        };
        r.close();
        assert!(r.finish(attempt.attempt, Ok(opened(0))).is_empty());
        assert_eq!(r.show()["status"]["open"], false);
        assert!(!dir.join(STATE_FILE).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
