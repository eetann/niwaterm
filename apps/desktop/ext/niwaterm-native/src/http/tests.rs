use std::io::{BufReader, Cursor};

use super as http;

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
