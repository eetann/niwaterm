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
    /// 端末の大きさが変わった。`seq`より前の出力は前の大きさで、`seq`から先は新しい大きさで解釈する
    Resize {
        seq: u64,
        cols: u16,
        rows: u16,
    },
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
const RESIZE: u8 = 5;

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
            Self::Resize { seq, cols, rows } => {
                let mut out = vec![RESIZE];
                out.extend_from_slice(&seq.to_be_bytes());
                out.extend_from_slice(&cols.to_be_bytes());
                out.extend_from_slice(&rows.to_be_bytes());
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
            Some(&RESIZE) => match (u64_at(1), payload.get(9..13)) {
                (Some(seq), Some(b)) => Ok(ServerMessage::Resize {
                    seq,
                    cols: u16::from_be_bytes([b[0], b[1]]),
                    rows: u16::from_be_bytes([b[2], b[3]]),
                }),
                _ => Err(too_short("resize")),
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

/// クライアントの複製へ当てること（[`Replicator::apply`]が返す）
#[derive(Debug, PartialEq, Eq)]
pub enum Update<'a> {
    /// スナップショットが揃った。これから端末を作り直す
    Snapshot(Vec<u8>),
    /// 続きの出力。そのまま流し込む
    Output(&'a [u8]),
    /// 端末の大きさを変える
    Resize {
        cols: u16,
        rows: u16,
    },
    Exit(Option<i32>),
}

/// サーバーから届いた端末のストリームを、クライアントの複製へ当てる順に並べ直す。
/// 分けて届くスナップショットを繋ぎ、通し番号が続いているかを確かめる（ADR 0012）
#[derive(Debug, Default)]
pub struct Replicator {
    /// 次の出力の先頭に来るはずの通し番号。最初のスナップショットが揃うまではNone
    expected: Option<u64>,
    /// 繋いでいる途中のスナップショット（通し番号, 大きさ, ここまでの中身）
    snapshot: Option<(u64, usize, Vec<u8>)>,
    /// 送り直しを頼んで、スナップショットを待っている
    resyncing: bool,
}

impl Replicator {
    /// ペイロードを1つ読み、複製へ当てることを返す。当てることが無ければNone。
    /// 読めないペイロードはErrで、呼び出し側は送り直しを頼む
    pub fn apply<'a>(&mut self, payload: &'a [u8]) -> Result<Option<Update<'a>>, String> {
        let message = ServerMessage::decode(payload)?;
        Ok(match message {
            ServerMessage::SnapshotBegin { seq, length } => {
                let length = usize::try_from(length)
                    .map_err(|_| format!("snapshot is too large: {length} bytes"))?;
                self.snapshot = Some((seq, length, Vec::with_capacity(length)));
                self.finish_snapshot()
            }
            ServerMessage::SnapshotData(data) => {
                let Some((_, length, buf)) = self.snapshot.as_mut() else {
                    return Err("snapshot data without its beginning".into());
                };
                if buf.len() + data.len() > *length {
                    self.snapshot = None;
                    return Err("snapshot data is longer than announced".into());
                }
                buf.extend_from_slice(data);
                self.finish_snapshot()
            }
            ServerMessage::Output { seq, data } => self
                .follow(seq, data.len() as u64)?
                .then_some(Update::Output(data)),
            ServerMessage::Resize { seq, cols, rows } => self
                .follow(seq, 0)?
                .then_some(Update::Resize { cols, rows }),
            ServerMessage::Exit(code) => Some(Update::Exit(code)),
        })
    }

    /// 通し番号`seq`から`len`バイトの続きを当ててよいか。合わなければ`Resync`を返させる
    fn follow(&mut self, seq: u64, len: u64) -> Result<bool, String> {
        if self.snapshot.is_some() {
            self.snapshot = None;
            return Err("stream message inside a snapshot".into());
        }
        let Some(expected) = self.expected else {
            return Ok(false);
        };
        if self.resyncing {
            return Ok(false);
        }
        if seq != expected {
            return Err(format!("expected seq {expected}, got {seq}"));
        }
        self.expected = Some(expected + len);
        Ok(true)
    }

    fn finish_snapshot(&mut self) -> Option<Update<'static>> {
        let (seq, length, buf) = self.snapshot.as_ref()?;
        if buf.len() < *length {
            return None;
        }
        self.expected = Some(*seq);
        self.resyncing = false;
        self.snapshot
            .take()
            .map(|(_, _, data)| Update::Snapshot(data))
    }

    /// 送り直しを頼む。スナップショットが揃うまで出力を当てない。[`Replicator::apply`]がErrを
    /// 返したら呼び、trueなら[`ClientMessage::Resync`]を送る。頼んだ後の食い違いでは送り直しを重ねない
    pub fn request_resync(&mut self) -> bool {
        self.snapshot = None;
        !std::mem::replace(&mut self.resyncing, true)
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
                "resize" => ServerMessage::Resize {
                    seq: m["seq"].as_u64().unwrap(),
                    cols: m["cols"].as_u64().unwrap() as u16,
                    rows: m["rows"].as_u64().unwrap() as u16,
                },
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
        assert!(ServerMessage::decode(&[RESIZE, 0, 0, 0, 0, 0, 0, 0, 0, 0, 80]).is_err());
    }

    fn begin(seq: u64, length: u64) -> Vec<u8> {
        ServerMessage::SnapshotBegin { seq, length }.encode()
    }

    fn output(seq: u64, data: &[u8]) -> Vec<u8> {
        ServerMessage::Output { seq, data }.encode()
    }

    #[test]
    fn replicator_joins_snapshot_chunks_then_follows_output() {
        let mut r = Replicator::default();
        // 最初のスナップショットより前の出力は当てる先が無い
        assert_eq!(r.apply(&output(0, b"early")), Ok(None));
        assert_eq!(r.apply(&begin(10, 5)), Ok(None));
        assert_eq!(
            r.apply(&ServerMessage::SnapshotData(b"ab").encode()),
            Ok(None)
        );
        assert_eq!(
            r.apply(&ServerMessage::SnapshotData(b"cde").encode()),
            Ok(Some(Update::Snapshot(b"abcde".to_vec())))
        );
        let first = output(10, b"hi");
        assert_eq!(r.apply(&first), Ok(Some(Update::Output(b"hi"))));
        let resize = ServerMessage::Resize {
            seq: 12,
            cols: 100,
            rows: 30,
        }
        .encode();
        assert_eq!(
            r.apply(&resize),
            Ok(Some(Update::Resize {
                cols: 100,
                rows: 30
            }))
        );
        let second = output(12, b"!");
        assert_eq!(r.apply(&second), Ok(Some(Update::Output(b"!"))));
        assert_eq!(
            r.apply(&ServerMessage::Exit(Some(3)).encode()),
            Ok(Some(Update::Exit(Some(3))))
        );
    }

    #[test]
    fn replicator_waits_for_a_new_snapshot_after_a_gap() {
        let mut r = Replicator::default();
        r.apply(&begin(0, 0)).unwrap();
        assert!(r.apply(&output(5, b"skipped")).is_err());
        assert!(r.request_resync());
        // 送り直しが届くまでは、続きに見える出力も当てず、送り直しも重ねない
        assert_eq!(r.apply(&output(12, b"x")), Ok(None));
        assert!(!r.request_resync());
        assert_eq!(r.apply(&begin(13, 1)), Ok(None));
        assert_eq!(
            r.apply(&ServerMessage::SnapshotData(b"s").encode()),
            Ok(Some(Update::Snapshot(b"s".to_vec())))
        );
        assert_eq!(r.apply(&output(13, b"y")), Ok(Some(Update::Output(b"y"))));
    }

    #[test]
    fn replicator_rejects_broken_snapshots() {
        let mut r = Replicator::default();
        assert!(
            r.apply(&ServerMessage::SnapshotData(b"x").encode())
                .is_err()
        );
        r.apply(&begin(0, 2)).unwrap();
        assert!(
            r.apply(&ServerMessage::SnapshotData(b"xyz").encode())
                .is_err()
        );
        r.apply(&begin(0, 2)).unwrap();
        assert!(r.apply(&output(0, b"in the middle")).is_err());
    }
}
