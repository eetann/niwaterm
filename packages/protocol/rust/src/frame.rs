//! 1本の接続に制御と端末ごとのストリームを多重化するフレーム。形式の正本は
//! packages/protocol/src/frame.ts（両方のテストがpackages/protocol/test-vectors.jsonを読む）

use std::io::{self, Read};

pub const HEADER_LENGTH: usize = 8;

/// 制御（JSONのRPC）のチャネル。端末のストリームは1以降を使う
pub const CONTROL_CHANNEL: u32 = 0;

/// 1フレームのペイロードの上限。壊れた・悪意のある長さで巨大な領域を確保しないため
pub const MAX_PAYLOAD: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub channel: u32,
    pub payload: Vec<u8>,
}

pub fn encode(channel: u32, payload: &[u8]) -> Vec<u8> {
    debug_assert!(payload.len() <= MAX_PAYLOAD);
    let mut out = Vec::with_capacity(HEADER_LENGTH + payload.len());
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    out.extend_from_slice(&channel.to_be_bytes());
    out.extend_from_slice(payload);
    out
}

/// 1フレーム読む。フレームの境目で接続が閉じたら`None`
pub fn read(reader: &mut impl Read) -> io::Result<Option<Frame>> {
    let mut header = [0u8; HEADER_LENGTH];
    let mut filled = 0;
    while filled < HEADER_LENGTH {
        match reader.read(&mut header[filled..]) {
            Ok(0) if filled == 0 => return Ok(None),
            Ok(0) => return Err(io::ErrorKind::UnexpectedEof.into()),
            Ok(n) => filled += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    let length = u32::from_be_bytes(header[..4].try_into().unwrap()) as usize;
    let channel = u32::from_be_bytes(header[4..].try_into().unwrap());
    if length > MAX_PAYLOAD {
        if looks_like_http(&header) {
            return Err(io::Error::new(io::ErrorKind::InvalidData, HttpRequest));
        }
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("frame payload is too large: {length} bytes"),
        ));
    }
    let mut payload = vec![0u8; length];
    reader.read_exact(&mut payload)?;
    Ok(Some(Frame { channel, payload }))
}

/// フレームの代わりにHTTPの要求が届いた。CLIがHTTPで話していた頃の古い`niwa`が繋いできたときに起きる
#[derive(Debug)]
pub struct HttpRequest;

impl std::fmt::Display for HttpRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("received an HTTP request instead of a frame (an old niwa CLI?)")
    }
}

impl std::error::Error for HttpRequest {}

/// [`read`]の失敗が、HTTPの要求が届いたためか
pub fn is_http_request(error: &io::Error) -> bool {
    error.get_ref().is_some_and(|e| e.is::<HttpRequest>())
}

fn looks_like_http(header: &[u8]) -> bool {
    ["GET ", "POST", "PUT ", "DELE", "HEAD", "PATC", "OPTI"]
        .iter()
        .any(|m| header.starts_with(m.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_http_requests_apart() {
        let mut http: &[u8] = b"POST /ping HTTP/1.1\r\nHost: localhost\r\n\r\n";
        assert!(is_http_request(&read(&mut http).unwrap_err()));
        let mut huge: &[u8] = &[0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0];
        assert!(!is_http_request(&read(&mut huge).unwrap_err()));
    }

    fn from_hex(hex: &str) -> Vec<u8> {
        (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect()
    }

    fn vectors() -> Vec<(u32, Vec<u8>, Vec<u8>)> {
        let text = include_str!("../../test-vectors.json");
        let json: serde_json::Value = serde_json::from_str(text).unwrap();
        json["frames"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| {
                (
                    v["channel"].as_u64().unwrap() as u32,
                    from_hex(v["payload"].as_str().unwrap()),
                    from_hex(v["frame"].as_str().unwrap()),
                )
            })
            .collect()
    }

    #[test]
    fn encodes_same_bytes_as_typescript() {
        for (channel, payload, frame) in vectors() {
            assert_eq!(encode(channel, &payload), frame);
        }
    }

    #[test]
    fn reads_consecutive_frames_until_eof() {
        let vectors = vectors();
        let bytes: Vec<u8> = vectors.iter().flat_map(|v| v.2.clone()).collect();
        let mut reader = bytes.as_slice();
        for (channel, payload, _) in &vectors {
            let frame = read(&mut reader).unwrap().unwrap();
            assert_eq!(frame.channel, *channel);
            assert_eq!(&frame.payload, payload);
        }
        assert_eq!(read(&mut reader).unwrap(), None);
    }

    #[test]
    fn eof_inside_frame_is_error() {
        let bytes = encode(1, b"abc");
        let mut reader = &bytes[..bytes.len() - 1];
        assert!(read(&mut reader).is_err());
    }

    #[test]
    fn rejects_oversized_length() {
        let mut bytes = ((MAX_PAYLOAD + 1) as u32).to_be_bytes().to_vec();
        bytes.extend_from_slice(&[0; 4]);
        let err = read(&mut bytes.as_slice()).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);
    }
}
