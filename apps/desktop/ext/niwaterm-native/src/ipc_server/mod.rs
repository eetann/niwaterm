//! CLI（`niwa`）からの接続を受けるIPCサーバー。HTTP/1.1をunix domain socketで受け、
//! Windowsでは加えてWSLから繋ぐためのTCPブリッジも受ける。
//!
//! リクエストの中身はアプリ側（src/core/ipc-handler.ts）が処理する。接続ごとのスレッドで
//! リクエストを読み、[`IpcServer::next`]でアプリ側へ渡し、[`IpcServer::respond`]の答えを書き戻す。
//! 待ち時間に上限は設けない。`popup open --wait`はポップアップが閉じるまで答えないため
//! （docs/known-issues/long-waiting-ipc-request-is-cut-at-10-seconds.md）。

mod bridge;
pub(crate) mod http;
mod listener;
#[cfg(test)]
mod tests;

use std::{
    collections::{BTreeMap, HashMap},
    io::BufReader,
    net::{SocketAddr, SocketAddrV4},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
};

use nsh_core::{JsonValue, prelude::*};
use serde_json::json;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

pub use http::{Request, Response};
use listener::Listener;

/// WSLブリッジの実ポートを書き出すファイル名。ソケットと同じディレクトリに置く。
/// WSLからはソケットは使えないが、regular fileなら/mnt/c越しに読めるため、CLIはこれで接続先を知る
/// （packages/cli/src/ipc-client.tsのreadBridgePortFileと揃えること）
const BRIDGE_PORT_FILE: &str = "bridge-port";

/// 動いているサーバーのソケットとWSLブリッジのポート。タブのシェルへ接続先として渡す
static LISTENING: Mutex<Option<(PathBuf, Option<u16>)>> = Mutex::new(None);

/// タブのシェルへ渡す、niwa CLIの接続先をこのインスタンスへ固定する環境変数
/// （wipとdailyを同時に動かしたときの混線を防ぐ）。CLIのpackages/cli/src/ipc-client.tsが読む
pub fn cli_connection_env() -> Vec<(String, String)> {
    let listening = LISTENING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    let (socket, port) = listening.unwrap_or_else(|| {
        let socket = crate::paths::with_process_env(|env| {
            crate::paths::socket_path(&crate::paths::state_dir(env, crate::paths::APP_VARIANT))
        });
        (socket, None)
    });
    vec![
        (
            "NIWATERM_SOCKET".to_owned(),
            socket.to_string_lossy().into_owned(),
        ),
        (
            "NIWATERM_BRIDGE_PORT".to_owned(),
            port.map(|p| p.to_string()).unwrap_or_default(),
        ),
        (
            "NIWATERM_APP_VARIANT".to_owned(),
            crate::paths::APP_VARIANT.to_owned(),
        ),
    ]
}

struct Incoming {
    id: u64,
    request: Request,
}

/// 答えを待っている接続。答えを送るか、サーバーを閉じて捨てると接続のスレッドが進む
type Waiting = Arc<Mutex<HashMap<u64, mpsc::Sender<Response>>>>;

/// 待ち受けのスレッドたちが共有するもの
struct Shared {
    stop: AtomicBool,
    next_id: AtomicU64,
    waiting: Waiting,
}

fn unavailable() -> Response {
    Response {
        status: 503,
        headers: vec![("content-type".into(), "text/plain; charset=UTF-8".into())],
        body: b"niwaterm is shutting down".to_vec(),
    }
}

/// 1接続を処理する。リクエストを読んでアプリ側へ渡し、答えを書く
fn serve(mut conn: Box<dyn listener::Conn>, shared: &Shared, tx: UnboundedSender<Incoming>) {
    let request = match http::read_request(&mut BufReader::new(&mut conn)) {
        Ok(Some(r)) => r,
        // 生死確認だけの接続や壊れたリクエストは黙って閉じる
        Ok(None) | Err(_) => return,
    };
    let id = shared.next_id.fetch_add(1, Ordering::Relaxed) + 1;
    let (answer_tx, answer_rx) = mpsc::channel();
    shared
        .waiting
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .insert(id, answer_tx);
    let sent = !shared.stop.load(Ordering::Relaxed) && tx.send(Incoming { id, request }).is_ok();
    // 待ち受けを止めたときにアプリ側の`next`が終われるよう、送り口はすぐ手放す
    drop(tx);
    let response = if sent {
        answer_rx.recv().unwrap_or_else(|_| unavailable())
    } else {
        shared
            .waiting
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&id);
        unavailable()
    };
    let _ = http::write_response(&mut conn, &response);
}

fn spawn_accept(listener: Listener, shared: Arc<Shared>, tx: UnboundedSender<Incoming>) {
    std::thread::spawn(move || {
        while !shared.stop.load(Ordering::Relaxed) {
            let Ok(conn) = listener.accept() else {
                if shared.stop.load(Ordering::Relaxed) {
                    break;
                }
                // 一時的な失敗（相手がすぐ切った等）で待ち受けごと止めない
                std::thread::sleep(std::time::Duration::from_millis(10));
                continue;
            };
            if shared.stop.load(Ordering::Relaxed) {
                break;
            }
            let shared = shared.clone();
            let tx = tx.clone();
            std::thread::spawn(move || serve(conn, &shared, tx));
        }
    });
}

/// 前のプロセスのソケットが残っていれば消す。生きているプロセスが使っていれば失敗にする
fn remove_stale_socket(path: &Path) -> Result<(), String> {
    if listener::connect_unix(path).is_ok() {
        return Err(format!(
            "socket {} is already in use by a live process",
            path.display()
        ));
    }
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("failed to remove {}: {e}", path.display())),
    }
}

/// CLIからの接続を受けるサーバー。閉じる（または捨てる）とソケットと`bridge-port`を消す。
#[class]
pub struct IpcServer {
    shared: Arc<Shared>,
    /// 待っている`next`が持ち出している間はNone
    requests: Option<UnboundedReceiver<Incoming>>,
    socket_path: PathBuf,
    port_file: Option<PathBuf>,
    bridge: Vec<SocketAddr>,
    log: Vec<String>,
    closed: bool,
}

impl IpcServer {
    fn shutdown(&mut self) {
        if self.closed {
            return;
        }
        self.closed = true;
        {
            let mut listening = LISTENING
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if listening
                .as_ref()
                .is_some_and(|(p, _)| *p == self.socket_path)
            {
                *listening = None;
            }
        }
        self.shared.stop.store(true, Ordering::Relaxed);
        // 答えを待っている接続には503を返させる
        self.shared
            .waiting
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
        listener::wake(Some(&self.socket_path), None);
        for addr in &self.bridge {
            listener::wake(None, Some(*addr));
        }
        if let Some(file) = &self.port_file {
            let _ = std::fs::remove_file(file);
        }
        let _ = std::fs::remove_file(&self.socket_path);
    }
}

impl Drop for IpcServer {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[class]
impl IpcServer {
    /// `socketPath`で待ち受ける。`bridge`がtrueなら、WSLから繋ぐためのTCPも受け、
    /// 実ポートをソケットと同じディレクトリの`bridge-port`へ書く。
    pub fn new(socket_path: String, bridge: bool) -> Result<Self, String> {
        let socket_path = PathBuf::from(socket_path);
        let dir = socket_path
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_default();
        // 状態ディレクトリは初回起動時には無い
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("failed to create {}: {e}", dir.display()))?;
        remove_stale_socket(&socket_path)?;
        // 前回のポートが残っているとCLIが古い（別プロセスが掴んだかもしれない）ポートへ繋ぐため、
        // listenして書き直す前に消す
        let port_file = dir.join(BRIDGE_PORT_FILE);
        let _ = std::fs::remove_file(&port_file);

        let unix = Listener::bind_unix(&socket_path)
            .map_err(|e| format!("failed to listen on {}: {e}", socket_path.display()))?;
        let shared = Arc::new(Shared {
            stop: AtomicBool::new(false),
            next_id: AtomicU64::new(0),
            waiting: Arc::default(),
        });
        let (tx, rx) = unbounded_channel();
        spawn_accept(unix, shared.clone(), tx.clone());

        let mut log = Vec::new();
        let mut addrs = Vec::new();
        if bridge {
            // 1つ目でOSにポートを割り当てさせ、2つ目以降は同じ番号を別アドレスで使う
            // （CLIが1つのポート番号だけを見れば済むように）。bind失敗はIPCサーバー本体を
            // 巻き込まないよう無視するが、WSLから繋がらない原因を追えるよう成否は必ず残す
            let mut port = 0;
            for ip in bridge::bind_addresses() {
                let addr = SocketAddr::V4(SocketAddrV4::new(ip, port));
                match Listener::bind_tcp(addr) {
                    Ok(l) => {
                        port = l.local_port().unwrap_or(port);
                        let bound = SocketAddr::V4(SocketAddrV4::new(ip, port));
                        log.push(format!("wsl bridge listening on {bound}"));
                        addrs.push(bound);
                        spawn_accept(l, shared.clone(), tx.clone());
                    }
                    Err(e) => log.push(format!("failed to listen wsl bridge on {ip}: {e}")),
                }
            }
        }
        drop(tx);
        let port_file = match addrs.first() {
            Some(addr) => {
                std::fs::write(&port_file, addr.port().to_string())
                    .map_err(|e| format!("failed to write {}: {e}", port_file.display()))?;
                Some(port_file)
            }
            None => None,
        };
        *LISTENING
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) =
            Some((socket_path.clone(), addrs.first().map(SocketAddr::port)));
        Ok(Self {
            shared,
            requests: Some(rx),
            socket_path,
            port_file,
            bridge: addrs,
            log,
            closed: false,
        })
    }

    /// WSLブリッジの実ポート。ブリッジを立てていなければnull。PTYへ`NIWATERM_BRIDGE_PORT`として渡す。
    pub fn bridge_port(&self) -> Option<f64> {
        self.bridge.first().map(|a| f64::from(a.port()))
    }

    /// 起動時の出来事（WSLブリッジのlisten結果）。アプリのログへ出す。
    pub fn messages(&self) -> Vec<String> {
        self.log.clone()
    }

    /// 次のリクエスト`{ id, method, path, query, headers, body }`。閉じたらnull。
    /// 答えは`respond`（本文が文字列）か`respondBytes`で返す。
    pub async fn next(this: Instance<Self>) -> JsonValue {
        let Some(mut rx) = this.with_mut(|s| s.requests.take()) else {
            return JsonValue::Null;
        };
        let incoming = rx.recv().await;
        if !this.is_disposed() {
            this.with_mut(|s| s.requests = Some(rx));
        }
        let Some(Incoming { id, request }) = incoming else {
            return JsonValue::Null;
        };
        json!({
            "id": id,
            "method": request.method,
            "path": request.path,
            "query": request.query,
            "headers": request.headers,
            "body": request.body,
        })
    }

    /// `next`で受けたリクエスト`id`に答える。
    pub fn respond(
        &mut self,
        id: f64,
        status: f64,
        headers: BTreeMap<String, String>,
        body: String,
    ) {
        self.respond_bytes(id, status, headers, body.into_bytes());
    }

    /// `respond`の本文がバイト列（スクリーンショットのPNG等）の版。
    pub fn respond_bytes(
        &mut self,
        id: f64,
        status: f64,
        headers: BTreeMap<String, String>,
        body: Vec<u8>,
    ) {
        let sender = self
            .shared
            .waiting
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&(id as u64));
        if let Some(sender) = sender {
            let _ = sender.send(Response {
                status: status as u16,
                headers: headers.into_iter().collect(),
                body,
            });
        }
    }

    /// 待ち受けをやめ、ソケットと`bridge-port`を消す。答えを待っている接続には503を返す。
    pub fn close(&mut self) {
        self.shutdown();
    }
}
