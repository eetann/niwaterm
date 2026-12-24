//! 接続先のホストの`localhost:<port>`への中継（`ssh -L`のようなもの）。GUIは手元の127.0.0.1で待ち受け、
//! 繋がってくるたびに中継のチャネルを1つ開いて、サーバーがホストの`localhost:<port>`へTCPで繋ぐ。
//! 接続先のブラウザタブで、ホストPCで動いている開発サーバーを開くために使う。
//!
//! 中継のチャネルは[`TUNNEL_CHANNEL_BASE`]以上の番号を使い、端末のストリームのチャネル（GUIのJSが1から振る）と
//! 重ならないようにする。中身は1バイトの種類の後に続ける

/// 中継に使うチャネルの番号の下限
pub const TUNNEL_CHANNEL_BASE: u32 = 0x8000_0000;

/// 中継のチャネルか
pub fn is_tunnel_channel(channel: u32) -> bool {
    channel >= TUNNEL_CHANNEL_BASE
}

const OPEN: u8 = 1;
const DATA: u8 = 2;
const CLOSE: u8 = 3;

/// 種類の1バイト。`Data`の中身はフレームの上限からこれを引いた長さまで
pub const DATA_HEADER: usize = 1;

/// クライアント（GUI）から届くもの
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TunnelClientMessage {
    /// ホストの`localhost:<port>`へ繋ぐよう頼む。チャネルの最初のメッセージ
    Open {
        port: u16,
    },
    Data(Vec<u8>),
    /// 手元の相手が閉じた
    Close,
}

/// サーバーから届くもの
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TunnelServerMessage {
    Data(Vec<u8>),
    /// ホスト側が閉じた・繋げなかった。理由（空なら相手が閉じただけ）
    Close(String),
}

impl TunnelClientMessage {
    pub fn encode(&self) -> Vec<u8> {
        match self {
            Self::Open { port } => {
                let mut out = vec![OPEN];
                out.extend_from_slice(&port.to_be_bytes());
                out
            }
            Self::Data(data) => {
                let mut out = Vec::with_capacity(1 + data.len());
                out.push(DATA);
                out.extend_from_slice(data);
                out
            }
            Self::Close => vec![CLOSE],
        }
    }

    pub fn decode(payload: &[u8]) -> Result<Self, String> {
        match payload.first() {
            Some(&OPEN) => payload
                .get(1..3)
                .map(|b| Self::Open {
                    port: u16::from_be_bytes([b[0], b[1]]),
                })
                .ok_or_else(|| "tunnel open payload is too short".to_owned()),
            Some(&DATA) => Ok(Self::Data(payload[1..].to_vec())),
            Some(&CLOSE) => Ok(Self::Close),
            Some(kind) => Err(format!("unknown tunnel kind: {kind}")),
            None => Err("empty tunnel payload".into()),
        }
    }
}

impl TunnelServerMessage {
    pub fn encode(&self) -> Vec<u8> {
        match self {
            Self::Data(data) => {
                let mut out = Vec::with_capacity(1 + data.len());
                out.push(DATA);
                out.extend_from_slice(data);
                out
            }
            Self::Close(reason) => {
                let mut out = vec![CLOSE];
                out.extend_from_slice(reason.as_bytes());
                out
            }
        }
    }

    pub fn decode(payload: &[u8]) -> Result<Self, String> {
        match payload.first() {
            Some(&DATA) => Ok(Self::Data(payload[1..].to_vec())),
            Some(&CLOSE) => Ok(Self::Close(
                String::from_utf8_lossy(&payload[1..]).into_owned(),
            )),
            Some(kind) => Err(format!("unknown tunnel kind: {kind}")),
            None => Err("empty tunnel payload".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_every_message() {
        for m in [
            TunnelClientMessage::Open { port: 5173 },
            TunnelClientMessage::Data(b"GET /".to_vec()),
            TunnelClientMessage::Close,
        ] {
            assert_eq!(TunnelClientMessage::decode(&m.encode()).unwrap(), m);
        }
        for m in [
            TunnelServerMessage::Data(b"HTTP/1.1 200".to_vec()),
            TunnelServerMessage::Close("refused".into()),
        ] {
            assert_eq!(TunnelServerMessage::decode(&m.encode()).unwrap(), m);
        }
    }

    #[test]
    fn tunnel_channels_do_not_overlap_terminal_channels() {
        assert!(!is_tunnel_channel(1));
        assert!(is_tunnel_channel(TUNNEL_CHANNEL_BASE));
        assert!(TunnelClientMessage::decode(&[OPEN, 1]).is_err());
    }
}
