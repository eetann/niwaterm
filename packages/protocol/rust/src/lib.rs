//! サーバーとクライアントの間のプロトコルのうち、Rustで読み書きする部分（フレーム・端末のストリーム・
//! unix domain socket）。形の正本はpackages/protocol/src/のTypeScriptで、両方のテストが
//! packages/protocol/test-vectors.jsonを読む。サーバー（apps/server）とGUIのRust拡張が使う

pub mod frame;
pub mod paths;
pub mod socket;
pub mod stream;
pub mod tunnel;

/// packages/protocol/src/control.tsの`PROTOCOL_VERSION`と揃える
pub const PROTOCOL_VERSION: u64 = 2;

/// サーバーの実行ファイルを見分ける値（大きさと更新時刻）。サーバーはhelloへの答えに自分の値を載せ、GUIは
/// 自分が起動するはずの実行ファイルの値と突き合わせて、アプリを更新した後も古いサーバーが残っていないかを見る。
/// 版の番号はビルドし直しても変わらないので、ファイルで見分ける
pub fn executable_stamp(path: &std::path::Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    let modified = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?;
    Some(format!(
        "{:x}-{:x}.{:x}",
        meta.len(),
        modified.as_secs(),
        modified.subsec_nanos()
    ))
}

/// helloへの答えに載せるサーバーの版（`<版>+<実行ファイルの値>`）
pub fn server_build(version: &str, executable: Option<&std::path::Path>) -> String {
    match executable.and_then(executable_stamp) {
        Some(stamp) => format!("{version}+{stamp}"),
        None => version.to_owned(),
    }
}
