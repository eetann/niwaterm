//! 文字を持たないキー（Enter・矢印・Ctrl+文字など）がPTYへ送るもの。

/// 文字のないキーが送るもの（xtermと同じ）
pub(super) fn key_bytes(key: &str, application_cursor: bool) -> Option<String> {
    let cursor = |c: char| {
        Some(if application_cursor {
            format!("\x1bO{c}")
        } else {
            format!("\x1b[{c}")
        })
    };
    match key {
        "enter" => Some("\r".into()),
        "backspace" => Some("\x7f".into()),
        "tab" => Some("\t".into()),
        "shift+tab" => Some("\x1b[Z".into()),
        "escape" => Some("\x1b".into()),
        "up" => cursor('A'),
        "down" => cursor('B'),
        "right" => cursor('C'),
        "left" => cursor('D'),
        "home" => cursor('H'),
        "end" => cursor('F'),
        "delete" => Some("\x1b[3~".into()),
        "pageup" => Some("\x1b[5~".into()),
        "pagedown" => Some("\x1b[6~".into()),
        _ => {
            let letter = key.strip_prefix("ctrl+")?;
            let c = letter.chars().next().filter(|c| c.is_ascii_lowercase())?;
            (letter.len() == 1).then(|| ((c as u8 - b'a' + 1) as char).to_string())
        }
    }
}

pub(super) const BOUND_KEYS: &[&str] = &[
    "enter",
    "backspace",
    "tab",
    "shift+tab",
    "escape",
    "up",
    "down",
    "right",
    "left",
    "home",
    "end",
    "delete",
    "pageup",
    "pagedown",
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arrows_follow_application_cursor_mode() {
        assert_eq!(key_bytes("up", false).as_deref(), Some("\x1b[A"));
        assert_eq!(key_bytes("up", true).as_deref(), Some("\x1bOA"));
    }

    #[test]
    fn ctrl_letters_send_control_codes() {
        assert_eq!(key_bytes("ctrl+a", false).as_deref(), Some("\x01"));
        assert_eq!(key_bytes("ctrl+c", false).as_deref(), Some("\x03"));
        assert_eq!(key_bytes("ctrl+z", false).as_deref(), Some("\x1a"));
        assert_eq!(key_bytes("ctrl+1", false), None);
        assert_eq!(key_bytes("ctrl+shift+a", false), None);
    }

    #[test]
    fn every_bound_key_sends_something() {
        for key in BOUND_KEYS {
            assert!(key_bytes(key, false).is_some(), "{key}");
        }
    }
}
