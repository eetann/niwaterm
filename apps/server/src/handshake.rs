//! 接続の最初のhelloを確かめ、welcomeかrejectを返す。メッセージの形の正本は
//! packages/protocol/src/control.ts

use serde_json::{Value, json};

pub use niwaterm_protocol::PROTOCOL_VERSION;

/// helloへの答えに載せるサーバーの情報
#[derive(Debug, Clone)]
pub struct ServerInfo {
    /// libghostty-vtの版
    pub vt: String,
    /// サーバーの版
    pub server: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Answer {
    /// 繋ぐ。`client`はログに出すクライアントの名前
    Welcome { message: Value, client: String },
    /// 答えを送ったら切る
    Reject(Value),
}

/// 断る答え。`reason`はpackages/protocol/src/control.tsの`RejectReason`
pub fn reject(info: &ServerInfo, reason: &str, message: String) -> Answer {
    Answer::Reject(json!({
        "type": "reject",
        "reason": reason,
        "message": message,
        "protocol": PROTOCOL_VERSION,
        "vt": info.vt,
        "server": info.server,
    }))
}

/// 制御チャネルで最初に届いたペイロードへの答え。`token`があれば、helloの認証に同じトークンを求める
pub fn answer(payload: &[u8], info: &ServerInfo, token: Option<&str>) -> Answer {
    let hello: Value = match serde_json::from_slice(payload) {
        Ok(v) => v,
        Err(e) => return reject(info, "handshake", format!("hello is not JSON: {e}")),
    };
    if hello["type"] != "hello" {
        return reject(info, "handshake", "the first message must be hello".into());
    }
    let Some(protocol) = hello["protocol"].as_u64() else {
        return reject(info, "handshake", "hello lacks protocol".into());
    };
    if protocol != PROTOCOL_VERSION {
        return reject(
            info,
            "protocol",
            format!("protocol {protocol} is not supported (server speaks {PROTOCOL_VERSION})"),
        );
    }
    // 端末の複製を持たないクライアント（CLIなど）はnullを送り、版を合わせなくてよい
    match &hello["vt"] {
        Value::Null => {}
        Value::String(vt) if *vt == info.vt => {}
        Value::String(vt) => {
            return reject(
                info,
                "vt",
                format!("libghostty-vt {vt} differs from the server's {}", info.vt),
            );
        }
        _ => {
            return reject(
                info,
                "handshake",
                "hello.vt must be a string or null".into(),
            );
        }
    }
    if let Some(token) = token {
        let auth = &hello["auth"];
        let given = (auth["type"] == "token")
            .then(|| auth["token"].as_str())
            .flatten();
        if !given.is_some_and(|given| crate::bridge::token_matches(token, given)) {
            return reject(info, "auth", "the token in hello does not match".into());
        }
    }
    Answer::Welcome {
        message: json!({
            "type": "welcome",
            "protocol": PROTOCOL_VERSION,
            "vt": info.vt,
            "server": info.server,
        }),
        client: hello["client"].as_str().unwrap_or("unknown").to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info() -> ServerInfo {
        ServerInfo {
            vt: "1.3.0".into(),
            server: "0.1.0".into(),
        }
    }

    fn reason(answer: Answer) -> String {
        match answer {
            Answer::Reject(v) => v["reason"].as_str().unwrap().to_owned(),
            Answer::Welcome { .. } => panic!("expected reject"),
        }
    }

    fn hello(protocol: u64, vt: Option<&str>, client: &str) -> Vec<u8> {
        serde_json::json!({ "type": "hello", "protocol": protocol, "vt": vt, "client": client })
            .to_string()
            .into_bytes()
    }

    #[test]
    fn welcomes_matching_versions() {
        let hello = &hello(PROTOCOL_VERSION, Some("1.3.0"), "gui");
        let Answer::Welcome { message, client } = answer(hello, &info(), None) else {
            panic!("expected welcome");
        };
        assert_eq!(client, "gui");
        assert_eq!(message["type"], "welcome");
        assert_eq!(message["vt"], "1.3.0");
    }

    #[test]
    fn welcomes_client_without_replica() {
        let hello = &hello(PROTOCOL_VERSION, None, "niwa");
        assert!(matches!(
            answer(hello, &info(), None),
            Answer::Welcome { .. }
        ));
    }

    #[test]
    fn rejects_other_protocol() {
        let hello = &hello(PROTOCOL_VERSION + 1, None, "niwa");
        assert_eq!(reason(answer(hello, &info(), None)), "protocol");
    }

    #[test]
    fn rejects_other_vt() {
        let hello = &hello(PROTOCOL_VERSION, Some("1.2.0"), "gui");
        assert_eq!(reason(answer(hello, &info(), None)), "vt");
    }

    #[test]
    fn checks_the_token_only_when_required() {
        let mut hello: serde_json::Value =
            serde_json::from_slice(&hello(PROTOCOL_VERSION, None, "niwa")).unwrap();
        let bytes = |v: &serde_json::Value| v.to_string().into_bytes();
        assert!(matches!(
            answer(&bytes(&hello), &info(), None),
            Answer::Welcome { .. }
        ));
        assert_eq!(reason(answer(&bytes(&hello), &info(), Some("abc"))), "auth");
        hello["auth"] = serde_json::json!({ "type": "token", "token": "abd" });
        assert_eq!(reason(answer(&bytes(&hello), &info(), Some("abc"))), "auth");
        hello["auth"] = serde_json::json!({ "type": "token", "token": "abc" });
        assert!(matches!(
            answer(&bytes(&hello), &info(), Some("abc")),
            Answer::Welcome { .. }
        ));
    }

    #[test]
    fn rejects_non_hello() {
        assert_eq!(reason(answer(b"{", &info(), None)), "handshake");
        let call = br#"{"type":"call","id":1,"method":"ping"}"#;
        assert_eq!(reason(answer(call, &info(), None)), "handshake");
    }
}
