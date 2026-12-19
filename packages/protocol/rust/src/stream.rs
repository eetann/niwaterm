//! 端末のストリーム（チャネル1以降）のペイロード。形式の正本は
//! packages/protocol/src/terminal.ts（両方のテストがpackages/protocol/test-vectors.jsonを読む）

/// サーバーからクライアントへ送るもの
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServerMessage<'a> {
    /// スナップショットの始まり。`seq`はスナップショットに流し込み済みの出力のバイト数
    SnapshotBegin {
        seq: u64,
        length: u64,
    },
    SnapshotData(&'a [u8]),
    /// PTYの出力。`seq`は先頭のバイトの通し番号
    Output {
        seq: u64,
        data: &'a [u8],
    },
    Exit(Option<i32>),
}

/// クライアントから届くもの
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClientMessage {
    Input(Vec<u8>),
    Resync,
}

const SNAPSHOT_BEGIN: u8 = 1;
const SNAPSHOT_DATA: u8 = 2;
const OUTPUT: u8 = 3;
const EXIT: u8 = 4;

const INPUT: u8 = 1;
const RESYNC: u8 = 2;

impl ServerMessage<'_> {
    pub fn encode(&self) -> Vec<u8> {
        match self {
            Self::SnapshotBegin { seq, length } => {
                let mut out = vec![SNAPSHOT_BEGIN];
                out.extend_from_slice(&seq.to_be_bytes());
                out.extend_from_slice(&length.to_be_bytes());
                out
            }
            Self::SnapshotData(data) => {
                let mut out = Vec::with_capacity(1 + data.len());
                out.push(SNAPSHOT_DATA);
                out.extend_from_slice(data);
                out
            }
            Self::Output { seq, data } => {
                let mut out = Vec::with_capacity(9 + data.len());
                out.push(OUTPUT);
                out.extend_from_slice(&seq.to_be_bytes());
                out.extend_from_slice(data);
                out
            }
            Self::Exit(code) => {
                let mut out = vec![EXIT, u8::from(code.is_some())];
                out.extend_from_slice(&code.unwrap_or(0).to_be_bytes());
                out
            }
        }
    }

    /// 種類と通し番号の頭の長さ。`Output`の中身はフレームの上限からこれを引いた長さまで
    pub const OUTPUT_HEADER: usize = 9;

    pub fn decode(payload: &[u8]) -> Result<ServerMessage<'_>, String> {
        let u64_at = |offset: usize| {
            payload
                .get(offset..offset + 8)
                .map(|b| u64::from_be_bytes(b.try_into().unwrap()))
        };
        let too_short =
            |kind: &str| format!("{kind} payload is too short: {} bytes", payload.len());
        match payload.first() {
            Some(&SNAPSHOT_BEGIN) => match (u64_at(1), u64_at(9)) {
                (Some(seq), Some(length)) => Ok(ServerMessage::SnapshotBegin { seq, length }),
                _ => Err(too_short("snapshotBegin")),
            },
            Some(&SNAPSHOT_DATA) => Ok(ServerMessage::SnapshotData(&payload[1..])),
            Some(&OUTPUT) => match u64_at(1) {
                Some(seq) => Ok(ServerMessage::Output {
                    seq,
                    data: &payload[Self::OUTPUT_HEADER..],
                }),
                None => Err(too_short("output")),
            },
            Some(&EXIT) => match payload.get(1..6) {
                Some(b) => Ok(ServerMessage::Exit(
                    (b[0] != 0).then(|| i32::from_be_bytes(b[1..].try_into().unwrap())),
                )),
                None => Err(too_short("exit")),
            },
            Some(kind) => Err(format!("unknown server stream kind: {kind}")),
            None => Err("empty stream payload".into()),
        }
    }
}

impl ClientMessage {
    pub fn encode(&self) -> Vec<u8> {
        match self {
            Self::Input(data) => {
                let mut out = Vec::with_capacity(1 + data.len());
                out.push(INPUT);
                out.extend_from_slice(data);
                out
            }
            Self::Resync => vec![RESYNC],
        }
    }

    pub fn decode(payload: &[u8]) -> Result<Self, String> {
        match payload.first() {
            Some(&INPUT) => Ok(Self::Input(payload[1..].to_vec())),
            Some(&RESYNC) => Ok(Self::Resync),
            Some(kind) => Err(format!("unknown client stream kind: {kind}")),
            None => Err("empty stream payload".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;

    fn from_hex(hex: &str) -> Vec<u8> {
        (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect()
    }

    fn vectors(side: &str) -> Vec<Value> {
        let text = include_str!("../../test-vectors.json");
        let json: Value = serde_json::from_str(text).unwrap();
        json["terminal"][side].as_array().unwrap().clone()
    }

    #[test]
    fn server_messages_round_trip_like_typescript() {
        let vectors = vectors("server");
        assert!(!vectors.is_empty());
        for v in vectors {
            let m = &v["message"];
            let data = m["data"].as_str().map(from_hex).unwrap_or_default();
            let message = match m["kind"].as_str().unwrap() {
                "snapshotBegin" => ServerMessage::SnapshotBegin {
                    seq: m["seq"].as_u64().unwrap(),
                    length: m["length"].as_u64().unwrap(),
                },
                "snapshotData" => ServerMessage::SnapshotData(&data),
                "output" => ServerMessage::Output {
                    seq: m["seq"].as_u64().unwrap(),
                    data: &data,
                },
                "exit" => ServerMessage::Exit(m["code"].as_i64().map(|c| c as i32)),
                kind => panic!("unknown kind {kind}"),
            };
            let payload = from_hex(v["payload"].as_str().unwrap());
            assert_eq!(message.encode(), payload, "{}", v["name"]);
            assert_eq!(
                ServerMessage::decode(&payload).unwrap(),
                message,
                "{}",
                v["name"]
            );
        }
    }

    #[test]
    fn client_messages_round_trip_like_typescript() {
        let vectors = vectors("client");
        assert!(!vectors.is_empty());
        for v in vectors {
            let m = &v["message"];
            let expected = match m["kind"].as_str().unwrap() {
                "input" => ClientMessage::Input(from_hex(m["data"].as_str().unwrap())),
                "resync" => ClientMessage::Resync,
                kind => panic!("unknown kind {kind}"),
            };
            let payload = from_hex(v["payload"].as_str().unwrap());
            assert_eq!(ClientMessage::decode(&payload).unwrap(), expected);
            assert_eq!(expected.encode(), payload);
        }
    }

    #[test]
    fn rejects_unknown_empty_or_short_messages() {
        assert!(ClientMessage::decode(&[9]).is_err());
        assert!(ClientMessage::decode(&[]).is_err());
        assert!(ServerMessage::decode(&[9]).is_err());
        assert!(ServerMessage::decode(&[]).is_err());
        assert!(ServerMessage::decode(&[SNAPSHOT_BEGIN, 0, 0]).is_err());
        assert!(ServerMessage::decode(&[OUTPUT, 0]).is_err());
        assert!(ServerMessage::decode(&[EXIT, 1]).is_err());
    }
}
