//! ビルドに使うghosttyのリリースタグ（リポジトリ直下のmise.tomlの`ghostty_ref`）を`NIWATERM_GHOSTTY_REF`として
//! 埋め込む。libghostty-vtの版の文字列はタグが違っても同じになるので、スナップショットの互換を見分けるのに使う
//! （vt::BuildInfo::id）

use std::path::Path;

fn ghostty_ref(mise_toml: &str) -> Option<&str> {
    mise_toml.lines().find_map(|line| {
        let (key, value) = line.split_once('=')?;
        (key.trim() == "ghostty_ref").then(|| value.trim().trim_matches('"'))
    })
}

fn main() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../mise.toml");
    println!("cargo:rerun-if-changed={}", path.display());
    let text = std::fs::read_to_string(&path).unwrap_or_default();
    let tag = ghostty_ref(&text).unwrap_or("unknown");
    println!("cargo:rustc-env=NIWATERM_GHOSTTY_REF={tag}");
}
