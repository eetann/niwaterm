use std::{
    collections::BTreeMap,
    io::{BufReader, Cursor, Read, Write},
    net::TcpStream,
    path::PathBuf,
    sync::atomic::{AtomicU32, Ordering},
};

use super::{IpcServer, http};

fn parse(raw: &str) -> http::Request {
    http::read_request(&mut BufReader::new(Cursor::new(raw.as_bytes().to_vec())))
        .unwrap()
        .unwrap()
}

#[test]
fn reads_request_with_query_and_body() {
    let req = parse(
        "POST /popup/open?wait=1&name=a%20b+c HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nX-Niwaterm-Tab-Id: t1\r\nContent-Length: 10\r\n\r\n{\"a\":\"é\"}",
    );
    assert_eq!(req.method, "POST");
    assert_eq!(req.path, "/popup/open");
    assert_eq!(req.query.get("wait").map(String::as_str), Some("1"));
    assert_eq!(req.query.get("name").map(String::as_str), Some("a b c"));
    assert_eq!(
        req.headers.get("x-niwaterm-tab-id").map(String::as_str),
        Some("t1")
    );
    assert_eq!(req.body, "{\"a\":\"é\"}");
}

#[test]
fn reads_chunked_body() {
    let req = parse(
        "POST /x HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n2;ext=1\r\nde\r\n0\r\n\r\n",
    );
    assert_eq!(req.body, "abcde");
}

#[test]
fn merges_repeated_headers() {
    let req = parse("GET / HTTP/1.1\r\nAccept: a\r\naccept: b\r\n\r\n");
    assert_eq!(req.headers.get("accept").map(String::as_str), Some("a, b"));
}

#[test]
fn empty_connection_is_no_request() {
    let mut r = BufReader::new(Cursor::new(Vec::new()));
    assert!(http::read_request(&mut r).unwrap().is_none());
}

#[test]
fn keeps_broken_percent_escapes() {
    let req = parse("GET /?a=%zz&b=%4 HTTP/1.1\r\n\r\n");
    assert_eq!(req.query.get("a").map(String::as_str), Some("%zz"));
    assert_eq!(req.query.get("b").map(String::as_str), Some("%4"));
}

#[test]
fn writes_response_with_length_and_close() {
    let mut out = Vec::new();
    http::write_response(
        &mut out,
        &http::Response {
            status: 421,
            headers: vec![
                ("content-type".into(), "application/json".into()),
                ("Content-Length".into(), "999".into()),
                ("x-bad".into(), "a\r\nb".into()),
            ],
            body: b"{}".to_vec(),
        },
    )
    .unwrap();
    assert_eq!(
        String::from_utf8(out).unwrap(),
        "HTTP/1.1 421 Misdirected Request\r\ncontent-type: application/json\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}"
    );
}

fn temp_dir() -> PathBuf {
    static N: AtomicU32 = AtomicU32::new(0);
    let dir = std::env::temp_dir().join(format!(
        "niwa-ipc-test-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// アプリ側の`next`の代わりに、受けたリクエストを1つ取り出す
fn next(server: &mut IpcServer) -> (u64, http::Request) {
    let incoming = server.requests.as_mut().unwrap().blocking_recv().unwrap();
    (incoming.id, incoming.request)
}

fn send(stream: &mut (impl Read + Write), raw: &str) -> String {
    stream.write_all(raw.as_bytes()).unwrap();
    let mut out = String::new();
    stream.read_to_string(&mut out).unwrap();
    out
}

#[cfg(unix)]
fn connect(path: &std::path::Path) -> std::os::unix::net::UnixStream {
    std::os::unix::net::UnixStream::connect(path).unwrap()
}

#[cfg(windows)]
fn connect(path: &std::path::Path) -> super::listener::win::UnixSocket {
    super::listener::win::UnixSocket::connect(path).unwrap()
}

#[test]
fn answers_over_unix_socket_and_bridge() {
    let dir = temp_dir();
    let sock = dir.join("niwaterm.sock");
    let mut server = IpcServer::new(sock.to_string_lossy().into_owned(), true).unwrap();
    let port = server.bridge_port().expect("bridge port") as u16;
    assert_eq!(
        std::fs::read_to_string(dir.join("bridge-port")).unwrap(),
        port.to_string()
    );

    let path = sock.clone();
    let client = std::thread::spawn(move || {
        send(
            &mut connect(&path),
            "GET /ping HTTP/1.1\r\nHost: localhost\r\n\r\n",
        )
    });
    let (id, req) = next(&mut server);
    assert_eq!(req.path, "/ping");
    server.respond(
        id as f64,
        200.0,
        BTreeMap::from([("content-type".into(), "application/json".into())]),
        "{\"ok\":true}".into(),
    );
    let out = client.join().unwrap();
    assert!(out.starts_with("HTTP/1.1 200 OK\r\n"), "{out}");
    assert!(out.ends_with("\r\n\r\n{\"ok\":true}"), "{out}");

    let client = std::thread::spawn(move || {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        send(&mut s, "POST /x HTTP/1.1\r\nContent-Length: 2\r\n\r\n{}")
    });
    let (id, req) = next(&mut server);
    assert_eq!(req.body, "{}");
    server.respond_bytes(id as f64, 200.0, BTreeMap::new(), vec![0, 1, 2]);
    let out = client.join().unwrap();
    assert!(out.ends_with("\r\n\r\n\0\u{1}\u{2}"), "{out:?}");

    server.close();
    assert!(!sock.exists());
    assert!(!dir.join("bridge-port").exists());
    let _ = std::fs::remove_dir(&dir);
}

#[test]
fn close_answers_waiting_requests_and_ends_next() {
    let dir = temp_dir();
    let sock = dir.join("niwaterm.sock");
    let mut server = IpcServer::new(sock.to_string_lossy().into_owned(), false).unwrap();
    assert_eq!(server.bridge_port(), None);
    let path = sock.clone();
    let client =
        std::thread::spawn(move || send(&mut connect(&path), "GET /wait HTTP/1.1\r\n\r\n"));
    let _ = next(&mut server);
    let mut rx = server.requests.take().unwrap();
    server.close();
    assert!(client.join().unwrap().starts_with("HTTP/1.1 503 "));
    assert!(rx.blocking_recv().is_none());
    let _ = std::fs::remove_dir(&dir);
}

#[test]
fn refuses_socket_of_live_process_and_replaces_stale_one() {
    let dir = temp_dir();
    let sock = dir.join("niwaterm.sock");
    let path = sock.to_string_lossy().into_owned();
    let mut first = IpcServer::new(path.clone(), false).unwrap();
    let err = IpcServer::new(path.clone(), false).err().unwrap();
    assert!(err.contains("already in use"), "{err}");
    first.close();

    // 強制終了で残ったソケットファイル（誰も待ち受けていない）は消して使い直す。
    // 待ち受けを作って閉じる形にすると、並行するPTYのテストが起動する子へ一瞬受け継がれて生きて見える
    std::fs::write(&sock, b"").unwrap();
    assert!(sock.exists());
    let mut second = IpcServer::new(path, false).unwrap();
    second.close();
    let _ = std::fs::remove_dir(&dir);
}
