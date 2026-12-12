//! 状態ディレクトリ（`paths::state_dir`）のファイルの読み書き。workspaces.jsonなど、
//! Electrobun版と同じ場所・同じ形式のファイルを扱う。nshのファイルAPIはアプリの領域の外へ
//! 書けないため、Rust側で読み書きする。

use std::path::{Path, PathBuf};

use crate::paths;

/// 状態ディレクトリの中のファイル。区切りや`..`を含む名前は受け付けない
pub fn path_of(dir: &Path, name: &str) -> Result<PathBuf, String> {
    let plain = !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains(['/', '\\', ':'])
        && !name.starts_with('.');
    if !plain {
        return Err(format!("invalid state file name: {name}"));
    }
    Ok(dir.join(name))
}

pub fn state_dir() -> PathBuf {
    paths::with_process_env(|env| paths::state_dir(env, paths::APP_VARIANT))
}

/// 読む。無ければNone
pub fn read(dir: &Path, name: &str) -> Result<Option<String>, String> {
    let path = path_of(dir, name)?;
    match std::fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{}: {e}", path.display())),
    }
}

/// 書く。今の中身を`<name>.bak`へ退避してから、一時ファイルをrenameで差し替える。
/// 本体は常に「前回の内容」か「今回の内容」のどちらかで、書きかけのまま残らない
pub fn write(dir: &Path, name: &str, text: &str) -> Result<(), String> {
    let path = path_of(dir, name)?;
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    // pidを挟むのは、同じアプリを二重起動したときに双方の書き込みが混ざらないようにするため
    let temp = dir.join(format!("{name}.{}.tmp", std::process::id()));
    std::fs::write(&temp, text).map_err(|e| format!("{}: {e}", temp.display()))?;
    let backup = dir.join(format!("{name}.bak"));
    if path.exists() {
        // Windowsのrenameは移動先があると失敗するので、先に古い控えを消す
        let _ = std::fs::remove_file(&backup);
        let _ = std::fs::rename(&path, &backup);
    }
    std::fs::rename(&temp, &path).map_err(|e| format!("{}: {e}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("niwa-state-{tag}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn rejects_names_outside_the_directory() {
        let dir = Path::new("/s");
        assert!(path_of(dir, "workspaces.json").is_ok());
        for bad in ["", "..", "../x", "a/b", "a\\b", "C:x", ".hidden"] {
            assert!(path_of(dir, bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn write_keeps_the_previous_content_as_backup() {
        let dir = temp_dir("bak");
        assert_eq!(read(&dir, "w.json").unwrap(), None);
        write(&dir, "w.json", "1").unwrap();
        write(&dir, "w.json", "2").unwrap();
        write(&dir, "w.json", "3").unwrap();
        assert_eq!(read(&dir, "w.json").unwrap().as_deref(), Some("3"));
        assert_eq!(read(&dir, "w.json.bak").unwrap().as_deref(), Some("2"));
        for f in ["w.json", "w.json.bak"] {
            std::fs::remove_file(dir.join(f)).unwrap();
        }
        std::fs::remove_dir(&dir).unwrap();
    }
}
