//! 設定ファイルをエディタで書くための型定義（`scripts/build-config-types.ts`が作る）を、
//! 設定ディレクトリの`.niwaterm-types/`へ同期する。形式はElectrobun版の`src/bun/config-module.ts`と同じで、
//! `niwa init`が作る設定ファイルは`/// <reference path>`でこれを読む。

use std::io;
use std::path::{Path, PathBuf};

/// 設定ディレクトリの下の同期先
const TYPES_DIR_NAME: &str = ".niwaterm-types";
/// パッケージに同梱する型定義のフォルダ（`mise run nsh:package`が置く）
const PACKAGED_DIR_NAME: &str = "niwaterm-config-types";
/// 中身のハッシュ。一致すれば同期しない
const STAMP_FILE_NAME: &str = "stamp";

/// アプリが持つ型定義のフォルダ。見つからなければNone（開発中に`.config-types-build/`をまだ作っていないなど）
pub fn build_dir() -> Option<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
    {
        #[cfg(target_os = "macos")]
        dirs.push(dir.join("../Resources").join(PACKAGED_DIR_NAME));
        dirs.push(dir.join(PACKAGED_DIR_NAME));
    }
    #[cfg(debug_assertions)]
    dirs.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../.config-types-build"));
    dirs.into_iter()
        .find(|dir| dir.join(STAMP_FILE_NAME).is_file())
}

/// 型定義を`config_dir`へ同期する。同期したらtrue。
///
/// stampが一致すれば何もしない（エディタの再解析やファイル監視を無駄に起こさないため）。
/// 設定ディレクトリが無い利用者（設定ファイル未作成）には何も作らない。
/// ディレクトリ自体をgitの管理から外す`.gitignore`も置き、dotfilesで設定を管理している利用者が
/// 除外設定を書かずに済むようにする
pub fn sync(config_dir: &Path, build_dir: &Path) -> io::Result<bool> {
    if !config_dir.is_dir() {
        return Ok(false);
    }
    let types_dir = config_dir.join(TYPES_DIR_NAME);
    let wanted = std::fs::read(build_dir.join(STAMP_FILE_NAME))?;
    if std::fs::read(types_dir.join(STAMP_FILE_NAME))
        .ok()
        .as_deref()
        == Some(wanted.as_slice())
    {
        return Ok(false);
    }
    // 古い版にしか無いファイルを残さないよう作り直す。消すのはアプリが管理するこのディレクトリだけ
    if types_dir.exists() {
        std::fs::remove_dir_all(&types_dir)?;
    }
    std::fs::create_dir_all(&types_dir)?;
    std::fs::write(types_dir.join(".gitignore"), "*\n")?;
    copy_tree(build_dir, &types_dir, true)?;
    // stampは最後に書く。途中で失敗したら次回の起動でやり直させるため
    std::fs::write(types_dir.join(STAMP_FILE_NAME), wanted)?;
    Ok(true)
}

/// `from`の中身を`to`へ写す。`skip_stamp`なら直下のstampは写さない
fn copy_tree(from: &Path, to: &Path, skip_stamp: bool) -> io::Result<()> {
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        if skip_stamp && name == STAMP_FILE_NAME {
            continue;
        }
        let dest = to.join(&name);
        // シンボリックリンクは辿った先を写す（node_modulesの型がリンクで置かれていることがある）
        let path = entry.path();
        if path.is_dir() {
            std::fs::create_dir_all(&dest)?;
            copy_tree(&path, &dest, false)?;
        } else {
            std::fs::copy(&path, &dest)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("niwa-types-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn build(dir: &Path, stamp: &str) {
        std::fs::create_dir_all(dir.join("node_modules/x")).unwrap();
        std::fs::write(
            dir.join("niwaterm.d.ts"),
            "declare module \"@niwaterm/config\" {}",
        )
        .unwrap();
        std::fs::write(dir.join("node_modules/x/index.d.ts"), "").unwrap();
        std::fs::write(dir.join(STAMP_FILE_NAME), stamp).unwrap();
    }

    #[test]
    fn copies_types_and_skips_when_stamp_matches() {
        let root = temp_dir("sync");
        let build_dir = root.join("build");
        let config_dir = root.join("config");
        std::fs::create_dir_all(&config_dir).unwrap();
        build(&build_dir, "v1");

        assert!(sync(&config_dir, &build_dir).unwrap());
        let types = config_dir.join(TYPES_DIR_NAME);
        assert!(types.join("niwaterm.d.ts").is_file());
        assert!(types.join("node_modules/x/index.d.ts").is_file());
        assert_eq!(
            std::fs::read_to_string(types.join(".gitignore")).unwrap(),
            "*\n"
        );
        assert_eq!(
            std::fs::read_to_string(types.join(STAMP_FILE_NAME)).unwrap(),
            "v1"
        );

        assert!(!sync(&config_dir, &build_dir).unwrap());
    }

    #[test]
    fn rebuilds_when_stamp_changes() {
        let root = temp_dir("rebuild");
        let build_dir = root.join("build");
        let config_dir = root.join("config");
        std::fs::create_dir_all(&config_dir).unwrap();
        build(&build_dir, "v1");
        sync(&config_dir, &build_dir).unwrap();
        let stale = config_dir.join(TYPES_DIR_NAME).join("old.d.ts");
        std::fs::write(&stale, "").unwrap();

        std::fs::write(build_dir.join(STAMP_FILE_NAME), "v2").unwrap();
        assert!(sync(&config_dir, &build_dir).unwrap());
        assert!(!stale.exists());
    }

    #[test]
    fn does_nothing_without_config_dir() {
        let root = temp_dir("noconfig");
        let build_dir = root.join("build");
        build(&build_dir, "v1");
        let config_dir = root.join("missing");
        assert!(!sync(&config_dir, &build_dir).unwrap());
        assert!(!config_dir.exists());
    }
}
