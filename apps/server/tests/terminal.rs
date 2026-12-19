//! サーバーで端末を動かし、クライアント側の複製（スナップショット＋通し番号付きの出力）が
//! 正本と同じ画面になるかを確かめる（ADR 0012）。シェルはモデルのタブとして起動する

mod common;

use common::{Client, TempDir, Viewer, active_tab, model_call, start_tab, start_with_shell};
use serde_json::json;

/// OSごとに、テストのシェル（`TEST_SHELL`）へ打つコマンド
fn script(unix: &str, windows: &str) -> String {
    format!("{}\r", if cfg!(windows) { windows } else { unix })
}

#[test]
fn replicas_follow_the_canonical_terminal() {
    let dir = TempDir::new("replica");
    let server = start_with_shell(&dir);
    let mut control = Client::attach(&server.socket);
    let (_, tab) = active_tab(&mut control);
    let id = start_tab(&mut control, &tab);

    let mut first = Viewer::attach(Client::attach(&server.socket), &id, 1);
    first.input(&script(
        r#"printf 'hel''lo\n'; read line; printf 'got %s\n' "$line"; exit 0"#,
        "Write-Output ('hel'+'lo'); $l = Read-Host; Write-Output ('got ' + $l); exit 0",
    ));
    // 打ったコマンド行の「hel''lo」ではなく、出力の「hello」を待つ
    first.wait_text("\nhello");

    // 出力の途中から繋いでも、スナップショットだけで同じ画面が出る
    let mut second = Viewer::attach(Client::attach(&server.socket), &id, 5);
    second.read_until("snapshot", |r| r.snapshots == 1);
    assert!(second.replica.text().contains("\nhello"));

    first.input("abc\r");
    first.wait_text("got abc");
    second.wait_text("got abc");

    for v in [&mut first, &mut second] {
        v.read_until("exit", |r| r.exit.is_some());
        assert_eq!(v.replica.exit, Some(Some(0)));
        assert_eq!(v.replica.gaps, 0);
    }
    assert_eq!(first.replica.text(), second.replica.text());
}

#[test]
fn resync_resends_snapshot_at_current_position() {
    let dir = TempDir::new("resync");
    let server = start_with_shell(&dir);
    let mut control = Client::attach(&server.socket);
    let (_, tab) = active_tab(&mut control);
    let id = start_tab(&mut control, &tab);
    let mut viewer = Viewer::attach(Client::attach(&server.socket), &id, 2);
    viewer.input(&script(
        "printf 're''ady'",
        "Write-Host -NoNewline ('re'+'ady')",
    ));
    viewer.wait_text("ready");
    let before = viewer.replica.text();

    viewer.client.send_frame(2, &[2]);
    viewer.read_until("second snapshot", |r| r.snapshots == 2);
    // 送り直しの後に届いたプロンプトの分だけ後ろへ伸びることはある
    assert!(viewer.replica.text().starts_with(&before));
    assert_eq!(viewer.replica.gaps, 0);
}

#[test]
fn attach_to_unknown_terminal_fails() {
    let dir = TempDir::new("unknown");
    let server = start_with_shell(&dir);
    let mut client = Client::attach(&server.socket);
    let answer = client.call(
        "terminal.attach",
        json!({ "id": "nope", "channel": 1 }),
        &mut Vec::new(),
    );
    assert_eq!(answer["error"]["message"], "no such terminal: nope");
}

/// 正本の画面の文字をモデル経由で取り出せる（`tab capture`の元）
#[test]
fn tab_text_comes_from_the_canonical_terminal() {
    let dir = TempDir::new("capture");
    let server = start_with_shell(&dir);
    let mut control = Client::attach(&server.socket);
    let (_, tab) = active_tab(&mut control);
    let id = start_tab(&mut control, &tab);
    let mut viewer = Viewer::attach(Client::attach(&server.socket), &id, 1);
    viewer.input(&script(
        "printf 'cap''tured\\n'",
        "Write-Output ('cap'+'tured')",
    ));
    viewer.wait_text("\ncaptured");
    let text = model_call(&mut control, "getTabText", json!([tab]));
    assert!(text.as_str().unwrap().contains("\ncaptured"), "{text}");
}

/// 読まずにいる間に大量の出力が溜まったクライアントへは、溜まった出力を送り続けず、
/// 捌けてからスナップショットで合わせ直す
#[cfg(unix)]
#[test]
fn lagging_client_catches_up_with_snapshot() {
    use std::{thread, time::Duration};

    let dir = TempDir::new("lag");
    let server = start_with_shell(&dir);
    let mut control = Client::attach(&server.socket);
    let (_, tab) = active_tab(&mut control);
    let id = start_tab(&mut control, &tab);
    let mut viewer = Viewer::attach(Client::attach(&server.socket), &id, 3);
    viewer.input(
        "yes 0123456789012345678901234567890123456789 | head -c 40000000; printf 'E''ND\\n'\r",
    );
    viewer.client.set_paused(true);
    thread::sleep(Duration::from_secs(3));
    viewer.client.set_paused(false);
    // head -cが行の途中で切るので、ENDは行頭に来ない。打ったコマンド行には「E''ND」と出る
    viewer.read_until("END", |r| r.text().contains("END"));
    assert!(
        viewer.replica.snapshots >= 2,
        "never resynced: {}",
        viewer.replica.snapshots
    );
}
