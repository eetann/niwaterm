//! サーバーのJS（js/main.ts）をbunで1ファイルにまとめ、実行ファイルへ埋め込めるようにする

use std::{env, path::PathBuf, process::Command};

fn main() {
    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let out = PathBuf::from(env::var("OUT_DIR").unwrap()).join("server.js");
    // main.tsが読み込む先（モデル・設定の解決・プロトコル）も変わればまとめ直す
    for dir in [
        "js",
        "../../packages/protocol/src",
        "../../packages/core",
        "../../packages/config/src",
    ] {
        println!("cargo:rerun-if-changed={}", manifest.join(dir).display());
    }

    println!(
        "cargo:rerun-if-changed={}",
        manifest.join("../../scripts/build-server-js.ts").display()
    );
    // 内蔵QuickJSはモジュールの読み込み口を持たせず、スクリプトとして評価する（scripts/build-server-js.ts）
    let status = Command::new("bun")
        .arg(manifest.join("../../scripts/build-server-js.ts"))
        .arg(&out)
        .status()
        .unwrap_or_else(|e| panic!("bunを起動できません（サーバーのJSのバンドルに要る）: {e}"));
    assert!(status.success(), "bun buildが失敗しました: {status}");
}
