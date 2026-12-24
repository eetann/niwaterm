//! 接続先を見ているGUIが送ってきた手元の設定ファイル（packages/core/guest-config.ts）を、接続ごとの
//! 一時ディレクトリへ書く。設定VMはファイルから読むので、一度ディスクへ置いてから評価する

use std::path::{Component, Path, PathBuf};

/// 接続`conn`の設定を置くディレクトリ。サーバーのプロセスごとに分ける（前に動いたサーバーの残りと混ぜない）
pub fn dir_of(conn: u64) -> PathBuf {
    std::env::temp_dir()
        .join("niwaterm-guest-config")
        .join(format!("{}-{conn}", std::process::id()))
}

/// ディレクトリの中を指す相対パスか。送り手（JS）でも確かめているが、書く前にもう一度確かめる
fn is_safe(rel: &str) -> bool {
    let path = Path::new(rel);
    !rel.is_empty()
        && !rel.contains('\\')
        && path.components().all(|c| matches!(c, Component::Normal(_)))
}

/// `files`（相対パス→中身）を接続`conn`のディレクトリへ書き直し、`entry`の絶対パスを返す。
/// 前に書いたファイルは消してから書く（消したimportが残らないように）
pub fn write(conn: u64, entry: &str, files: &[(String, String)]) -> Result<PathBuf, String> {
    if !is_safe(entry) {
        return Err(format!("unsafe path: {entry}"));
    }
    let dir = dir_of(conn);
    remove(conn);
    for (rel, text) in files {
        if !is_safe(rel) {
            return Err(format!("unsafe path: {rel}"));
        }
        let path = dir.join(rel);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
        }
        std::fs::write(&path, text).map_err(|e| format!("{}: {e}", path.display()))?;
    }
    Ok(dir.join(entry))
}

/// 接続`conn`のディレクトリを消す
pub fn remove(conn: u64) {
    let _ = std::fs::remove_dir_all(dir_of(conn));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_files_under_the_connection_directory_and_rejects_escapes() {
        let conn = 900_000 + u64::from(std::process::id() % 1000);
        let entry = write(
            conn,
            "niwaterm.config.ts",
            &[
                ("niwaterm.config.ts".into(), "export default {}".into()),
                ("keys/a.ts".into(), "x".into()),
            ],
        )
        .unwrap();
        assert!(entry.starts_with(dir_of(conn)));
        assert_eq!(
            std::fs::read_to_string(dir_of(conn).join("keys/a.ts")).unwrap(),
            "x"
        );

        // 書き直すと、送られなかったファイルは消える
        write(
            conn,
            "niwaterm.config.ts",
            &[("niwaterm.config.ts".into(), "y".into())],
        )
        .unwrap();
        assert!(!dir_of(conn).join("keys/a.ts").exists());

        for bad in ["../x.ts", "/etc/x", "a/../../b", ""] {
            assert!(
                write(conn, "niwaterm.config.ts", &[(bad.into(), "x".into())]).is_err(),
                "{bad}"
            );
        }
        remove(conn);
        assert!(!dir_of(conn).exists());
    }
}
