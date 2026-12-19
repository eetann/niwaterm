//! サーバーのJS（js/main.ts）をbunで1ファイルにまとめ、実行ファイルへ埋め込めるようにする

use std::{env, path::PathBuf, process::Command};

fn main() {
    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let out = PathBuf::from(env::var("OUT_DIR").unwrap()).join("server.js");
    for dir in ["js", "../../packages/protocol/src"] {
        println!("cargo:rerun-if-changed={}", manifest.join(dir).display());
    }

    // 内蔵QuickJSはモジュールの読み込み口を持たせず、スクリプトとして評価する
    let status = Command::new("bun")
        .arg("build")
        .arg(manifest.join("js/main.ts"))
        .arg("--format=iife")
        .arg("--target=browser")
        .arg("--outfile")
        .arg(&out)
        .status()
        .unwrap_or_else(|e| panic!("bunを起動できません（サーバーのJSのバンドルに要る）: {e}"));
    assert!(status.success(), "bun buildが失敗しました: {status}");
}
