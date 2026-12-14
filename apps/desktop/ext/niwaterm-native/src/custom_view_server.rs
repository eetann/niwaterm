//! カスタムビュー（設定の`customViews`）のディレクトリを、127.0.0.1のHTTPで配る。
//!
//! nshのWebViewは`http`・`https`しか開けず、インラインのHTMLに`file:`の`baseUrl`も渡せないため、
//! HTMLを文字列で渡すと相対パスの画像・CSS・JSが読めない
//! （docs/known-issues/nsh-custom-view-relative-assets-do-not-load.md）。そこでHTMLのあるディレクトリを
//! ここで配り、WebViewにはそのURLを`src`で開かせる。
//!
//! 同じ機械のほかのプロセスからも127.0.0.1には繋がるので、ディレクトリごとに推測できない字列
//! （トークン）をパスの先頭に置き、知らないトークンには何も返さない。`Host`がこのサーバーでない
//! リクエスト（DNS rebindingで外のページから来たもの）も断る。

use std::{
    collections::HashMap,
    hash::{BuildHasher, Hasher, RandomState},
    io::BufReader,
    net::{Ipv4Addr, SocketAddrV4, TcpListener, TcpStream},
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
};

use crate::ipc_server::http::{self, Response};

struct Server {
    port: u16,
    /// トークン→配るディレクトリ（正規化済み）
    roots: Arc<Mutex<HashMap<String, PathBuf>>>,
}

static SERVER: OnceLock<Option<Server>> = OnceLock::new();

/// 推測できないトークン。`RandomState`は生成ごとにOSの乱数で鍵を作るので、その出力を2つつなぐ
fn token() -> String {
    let part = || {
        let mut h = RandomState::new().build_hasher();
        h.write_u128(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or_default(),
        );
        h.finish()
    };
    format!("{:016x}{:016x}", part(), part())
}

fn server() -> Option<&'static Server> {
    SERVER
        .get_or_init(|| {
            let listener = TcpListener::bind(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 0))
                .inspect_err(|err| eprintln!("[customView] サーバーを開けませんでした: {err}"))
                .ok()?;
            let port = listener.local_addr().ok()?.port();
            let roots = Arc::new(Mutex::new(HashMap::new()));
            let shared = Arc::clone(&roots);
            std::thread::spawn(move || {
                for conn in listener.incoming().flatten() {
                    let roots = Arc::clone(&shared);
                    std::thread::spawn(move || serve(conn, port, &roots));
                }
            });
            Some(Server { port, roots })
        })
        .as_ref()
}

/// ファイル`file`（カスタムビューのHTML）を開くURL。そのディレクトリを配り始める。
/// ファイルが無い・サーバーを開けないときはNone
pub fn url_for(file: &Path) -> Option<String> {
    let file = file.canonicalize().ok()?;
    let dir = file.parent()?.to_path_buf();
    let name = file.file_name()?.to_str()?;
    let server = server()?;
    let mut roots = server.roots.lock().ok()?;
    let token = match roots.iter().find(|(_, root)| **root == dir) {
        Some((token, _)) => token.clone(),
        None => {
            let token = token();
            roots.insert(token.clone(), dir);
            token
        }
    };
    Some(format!(
        "http://127.0.0.1:{}/{token}/{}",
        server.port,
        encode_segment(name)
    ))
}

fn encode_segment(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            out.push(char::from(b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// パスのパーセントエンコードを戻す（URLのパスなので`+`は空白にしない）
fn decode_path(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// リクエストのパス（`/<token>/<相対パス>`）から読むファイル。ディレクトリの外は指せない
pub(crate) fn resolve(roots: &HashMap<String, PathBuf>, path: &str) -> Option<PathBuf> {
    let rest = path.strip_prefix('/')?;
    let (token, rel) = rest.split_once('/').unwrap_or((rest, ""));
    let root = roots.get(token)?;
    let rel = decode_path(rel)?;
    let rel = Path::new(&rel);
    // `..`・絶対パス・ドライブ名を含むパスは、正規化する前に断る
    if !rel.components().all(|c| matches!(c, Component::Normal(_))) {
        return None;
    }
    let mut target = root.join(rel);
    if target.is_dir() {
        target.push("index.html");
    }
    // シンボリックリンクでディレクトリの外へ出るものも断る
    let target = target.canonicalize().ok()?;
    target.starts_with(root).then_some(target)
}

fn content_type(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "txt" | "md" => "text/plain; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "wasm" => "application/wasm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        _ => "application/octet-stream",
    }
}

fn plain(status: u16) -> Response {
    Response {
        status,
        headers: vec![("content-type".into(), "text/plain; charset=utf-8".into())],
        body: Vec::new(),
    }
}

pub(crate) fn respond(
    roots: &HashMap<String, PathBuf>,
    port: u16,
    req: &http::Request,
) -> Response {
    let host_ok = req
        .headers
        .get("host")
        .is_some_and(|h| h == &format!("127.0.0.1:{port}") || h == &format!("localhost:{port}"));
    if !host_ok {
        return plain(421);
    }
    if req.method != "GET" {
        return plain(405);
    }
    let Some(file) = resolve(roots, &req.path) else {
        return plain(404);
    };
    match std::fs::read(&file) {
        Ok(body) => Response {
            status: 200,
            headers: vec![
                ("content-type".into(), content_type(&file).into()),
                // 設定を書き換えたら再読み込みで反映させる
                ("cache-control".into(), "no-store".into()),
                ("x-content-type-options".into(), "nosniff".into()),
            ],
            body,
        },
        Err(_) => plain(404),
    }
}

fn serve(mut conn: TcpStream, port: u16, roots: &Mutex<HashMap<String, PathBuf>>) {
    let Ok(Some(req)) = http::read_request(&mut BufReader::new(&mut conn)) else {
        return;
    };
    let res = match roots.lock() {
        Ok(roots) => respond(&roots, port, &req),
        Err(_) => plain(500),
    };
    let _ = http::write_response(&mut conn, &res);
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;

    fn fixture() -> (PathBuf, HashMap<String, PathBuf>) {
        let base = std::env::temp_dir().join(format!("niwaterm-cv-{}", token()));
        let root = base.join("view");
        std::fs::create_dir_all(root.join("img")).unwrap();
        std::fs::write(root.join("index.html"), "<img src=\"img/a b.png\">").unwrap();
        std::fs::write(root.join("img/a b.png"), [1, 2, 3]).unwrap();
        std::fs::write(base.join("secret.txt"), "x").unwrap();
        let root = root.canonicalize().unwrap();
        (base, HashMap::from([("tok".to_owned(), root)]))
    }

    fn get(path: &str, host: &str) -> http::Request {
        http::Request {
            method: "GET".into(),
            path: path.into(),
            query: BTreeMap::new(),
            headers: BTreeMap::from([("host".to_owned(), host.to_owned())]),
            body: String::new(),
        }
    }

    #[test]
    fn serves_files_under_the_token_directory() {
        let (_base, roots) = fixture();
        let res = respond(&roots, 80, &get("/tok/img/a%20b.png", "127.0.0.1:80"));
        assert_eq!(res.status, 200);
        assert_eq!(res.body, vec![1, 2, 3]);
        assert!(
            res.headers
                .iter()
                .any(|(k, v)| k == "content-type" && v == "image/png")
        );
        let index = respond(&roots, 80, &get("/tok/", "127.0.0.1:80"));
        assert_eq!(index.status, 200);
    }

    #[test]
    fn refuses_unknown_tokens_paths_outside_and_foreign_hosts() {
        let (_base, roots) = fixture();
        assert_eq!(
            respond(&roots, 80, &get("/other/index.html", "127.0.0.1:80")).status,
            404
        );
        assert_eq!(
            respond(&roots, 80, &get("/tok/../secret.txt", "127.0.0.1:80")).status,
            404
        );
        assert_eq!(
            respond(&roots, 80, &get("/tok/%2e%2e/secret.txt", "127.0.0.1:80")).status,
            404
        );
        assert_eq!(
            respond(&roots, 80, &get("/tok/index.html", "evil.example:80")).status,
            421
        );
        let mut post = get("/tok/index.html", "127.0.0.1:80");
        post.method = "POST".into();
        assert_eq!(respond(&roots, 80, &post).status, 405);
    }

    #[test]
    fn url_for_serves_the_html_directory() {
        let (base, _) = fixture();
        let url = url_for(&base.join("view/index.html")).unwrap();
        assert!(url.starts_with("http://127.0.0.1:"));
        assert!(url.ends_with("/index.html"));
        // 同じディレクトリは同じトークンで配る
        assert_eq!(url_for(&base.join("view/index.html")).unwrap(), url);
        assert!(url_for(&base.join("view/missing.html")).is_none());
    }
}
