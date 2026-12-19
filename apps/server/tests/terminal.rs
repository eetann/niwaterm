//! サーバーで端末を動かし、クライアント側の複製（スナップショット＋通し番号付きの出力）が
//! 正本と同じ画面になるかを確かめる（ADR 0012）

mod common;

use common::{Client, start};
use niwaterm_server::frame::{CONTROL_CHANNEL, Frame};
use niwaterm_term::vt::Terminal;
use serde_json::{Value, json};

/// クライアント側の端末の複製。packages/protocol/src/terminal.tsの形式を読む
#[derive(Default)]
struct Replica {
    term: Option<Terminal>,
    /// 次の出力の先頭に来るはずの通し番号
    expected: u64,
    /// 受け取り途中のスナップショット（通し番号・全体の長さ・ここまでの中身）
    snapshot: Option<(u64, usize, Vec<u8>)>,
    snapshots: usize,
    /// スナップショットの直後ではない所で番号が飛んだ回数
    gaps: usize,
    exit: Option<Option<i32>>,
}

impl Replica {
    fn apply(&mut self, payload: &[u8]) {
        let u64_at = |i: usize| u64::from_be_bytes(payload[i..i + 8].try_into().unwrap());
        match payload[0] {
            1 => {
                assert!(self.snapshot.is_none(), "snapshot inside snapshot");
                self.snapshot = Some((u64_at(1), u64_at(9) as usize, Vec::new()));
                self.finish_snapshot();
            }
            2 => {
                let (_, _, data) = self.snapshot.as_mut().expect("data without begin");
                data.extend_from_slice(&payload[1..]);
                self.finish_snapshot();
            }
            3 => {
                assert!(self.snapshot.is_none(), "output inside snapshot");
                let seq = u64_at(1);
                if seq != self.expected {
                    self.gaps += 1;
                    return;
                }
                let data = &payload[9..];
                self.term
                    .as_mut()
                    .expect("output before snapshot")
                    .write(data);
                self.expected += data.len() as u64;
            }
            4 => {
                let code = i32::from_be_bytes(payload[2..6].try_into().unwrap());
                self.exit = Some((payload[1] != 0).then_some(code));
            }
            kind => panic!("unknown stream kind {kind}"),
        }
    }

    fn finish_snapshot(&mut self) {
        let Some((seq, len, data)) = &self.snapshot else {
            return;
        };
        if data.len() < *len {
            return;
        }
        assert_eq!(data.len(), *len);
        self.term = Some(Terminal::restore(data, 10_000, |_| {}).unwrap());
        self.expected = *seq;
        self.snapshots += 1;
        self.snapshot = None;
    }

    fn text(&self) -> String {
        self.term.as_ref().map(Terminal::text).unwrap_or_default()
    }
}

/// 1本の接続と、チャネルごとの複製
struct Viewer {
    client: Client,
    channel: u32,
    replica: Replica,
}

impl Viewer {
    fn attach(client: Client, id: &str, channel: u32) -> Self {
        let mut v = Self {
            client,
            channel,
            replica: Replica::default(),
        };
        let mut early = Vec::new();
        let answer = v.client.call(
            "terminal.attach",
            json!({ "id": id, "channel": channel }),
            &mut early,
        );
        assert_eq!(answer["type"], "result", "{answer}");
        for f in early {
            v.take(&f);
        }
        v
    }

    fn take(&mut self, frame: &Frame) {
        if frame.channel == self.channel {
            self.replica.apply(&frame.payload);
        } else {
            assert_eq!(frame.channel, CONTROL_CHANNEL, "frame on a foreign channel");
        }
    }

    /// `until`が満たされるまで読む
    fn read_until(&mut self, what: &str, until: impl Fn(&Replica) -> bool) {
        while !until(&self.replica) {
            let frame = match self.client.poll() {
                Some(Some(frame)) => frame,
                Some(None) => panic!("closed while waiting for {what}"),
                None => panic!(
                    "timed out waiting for {what}; replica:\n{}",
                    self.replica.text()
                ),
            };
            self.take(&frame);
        }
    }

    fn wait_text(&mut self, needle: &str) {
        self.read_until(needle, |r| r.text().contains(needle));
    }

    fn input(&mut self, text: &str) {
        let mut payload = vec![1u8];
        payload.extend_from_slice(text.as_bytes());
        self.client.send_frame(self.channel, &payload);
    }
}

/// OSごとの起動コマンド
fn script(unix: &str, windows: &str) -> Value {
    if cfg!(windows) {
        json!(["powershell.exe", "-NoProfile", "-Command", windows])
    } else {
        json!(["sh", "-c", unix])
    }
}

fn spawn_terminal(client: &mut Client, argv: Value) -> String {
    let answer = client.call(
        "terminal.spawn",
        json!({ "argv": argv, "cols": 80, "rows": 24 }),
        &mut Vec::new(),
    );
    assert_eq!(answer["type"], "result", "{answer}");
    answer["result"]["id"].as_str().unwrap().to_owned()
}

#[test]
fn replicas_follow_the_canonical_terminal() {
    let server = start();
    let mut control = Client::attach(&server.socket);
    let id = spawn_terminal(
        &mut control,
        script(
            r#"printf 'hello\n'; read line; printf 'got %s\n' "$line"; sleep 0.5"#,
            "Write-Output hello; $l = Read-Host; Write-Output ('got ' + $l); Start-Sleep -Milliseconds 500",
        ),
    );

    let mut first = Viewer::attach(Client::attach(&server.socket), &id, 1);
    first.wait_text("hello");

    // 出力の途中から繋いでも、スナップショットだけで同じ画面が出る
    let mut second = Viewer::attach(Client::attach(&server.socket), &id, 5);
    second.read_until("snapshot", |r| r.snapshots == 1);
    assert!(second.replica.text().contains("hello"));

    first.input("abc\r");
    first.wait_text("got abc");
    second.wait_text("got abc");

    for v in [&mut first, &mut second] {
        v.read_until("exit", |r| r.exit.is_some());
        assert_eq!(v.replica.exit, Some(Some(0)));
        assert_eq!(v.replica.gaps, 0);
    }
    assert_eq!(first.replica.text(), second.replica.text());

    let list = control.call("terminal.list", json!({}), &mut Vec::new());
    assert_eq!(list["result"], json!([]));
}

#[test]
fn resync_resends_snapshot_at_current_position() {
    let server = start();
    let mut control = Client::attach(&server.socket);
    let id = spawn_terminal(
        &mut control,
        script(
            "printf ready; sleep 30",
            "Write-Host -NoNewline ready; Start-Sleep 30",
        ),
    );
    let mut viewer = Viewer::attach(Client::attach(&server.socket), &id, 2);
    viewer.wait_text("ready");
    let before = viewer.replica.text();

    viewer.client.send_frame(2, &[2]);
    viewer.read_until("second snapshot", |r| r.snapshots == 2);
    assert_eq!(viewer.replica.text(), before);

    let answer = control.call("terminal.kill", json!({ "id": id }), &mut Vec::new());
    assert_eq!(answer["type"], "result");
    viewer.read_until("exit", |r| r.exit.is_some());
}

#[test]
fn attach_to_unknown_terminal_fails() {
    let server = start();
    let mut client = Client::attach(&server.socket);
    let answer = client.call(
        "terminal.attach",
        json!({ "id": "nope", "channel": 1 }),
        &mut Vec::new(),
    );
    assert_eq!(answer["error"]["message"], "no such terminal: nope");
}

/// 読まずにいる間に大量の出力が溜まったクライアントへは、溜まった出力を送り続けず、
/// 捌けてからスナップショットで合わせ直す
#[cfg(unix)]
#[test]
fn lagging_client_catches_up_with_snapshot() {
    use std::{thread, time::Duration};

    let server = start();
    let mut control = Client::attach(&server.socket);
    let id = spawn_terminal(
        &mut control,
        json!([
            "sh",
            "-c",
            "yes 0123456789012345678901234567890123456789 | head -c 40000000; printf 'END\\n'; sleep 2"
        ]),
    );
    let mut viewer = Viewer::attach(Client::attach(&server.socket), &id, 3);
    viewer.client.set_paused(true);
    thread::sleep(Duration::from_secs(3));
    viewer.client.set_paused(false);
    viewer.read_until("exit", |r| r.exit.is_some());
    assert!(
        viewer.replica.snapshots >= 2,
        "never resynced: {}",
        viewer.replica.snapshots
    );
    assert!(viewer.replica.text().contains("END"));
}
