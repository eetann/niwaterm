//! 文字を持たないキー（Enter・矢印・Ctrl+文字・Alt+文字など）がPTYへ送るもの。xtermと同じ形で送る。
//!
//! 隠したテキスト欄にフォーカスがある間、nshはキーを欄の編集とIMEへ回し、キーのイベントを
//! 知らせない。そのため送りたいキーは組み合わせごとに割り当てておく。

/// 割り当てたキーが送るもの
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum KeyBytes {
    /// どのモードでも同じ
    Fixed(String),
    /// 修飾なしの矢印・Home・End。`ESC [ x`、アプリケーションカーソルモード（DEC 1）では`ESC O x`
    Cursor(char),
}

impl KeyBytes {
    pub(super) fn encode(&self, application_cursor: bool) -> String {
        match self {
            Self::Fixed(s) => s.clone(),
            Self::Cursor(c) if application_cursor => format!("\x1bO{c}"),
            Self::Cursor(c) => format!("\x1b[{c}"),
        }
    }
}

/// 矢印・Home・Endと、CSIの最後の文字
const CURSOR_KEYS: [(&str, char); 6] = [
    ("up", 'A'),
    ("down", 'B'),
    ("right", 'C'),
    ("left", 'D'),
    ("home", 'H'),
    ("end", 'F'),
];

/// `ESC [ n ~`で送るキー
const TILDE_KEYS: [(&str, u8); 4] = [("insert", 2), ("delete", 3), ("pageup", 5), ("pagedown", 6)];

/// F1〜F4は`ESC O P`〜`S`（修飾ありは`ESC [ 1 ; m P`〜`S`）、F5以降は`ESC [ n ~`
enum Function {
    Ss3(char),
    Tilde(u8),
}

const FUNCTION_KEYS: [(&str, Function); 12] = [
    ("f1", Function::Ss3('P')),
    ("f2", Function::Ss3('Q')),
    ("f3", Function::Ss3('R')),
    ("f4", Function::Ss3('S')),
    ("f5", Function::Tilde(15)),
    ("f6", Function::Tilde(17)),
    ("f7", Function::Tilde(18)),
    ("f8", Function::Tilde(19)),
    ("f9", Function::Tilde(20)),
    ("f10", Function::Tilde(21)),
    ("f11", Function::Tilde(23)),
    ("f12", Function::Tilde(24)),
];

/// xtermの修飾パラメータ。1に、Shiftで1、Altで2、Ctrlで4を足す
const MODIFIERS: [(&str, u8); 7] = [
    ("shift+", 2),
    ("alt+", 3),
    ("shift+alt+", 4),
    ("ctrl+", 5),
    ("ctrl+shift+", 6),
    ("ctrl+alt+", 7),
    ("ctrl+shift+alt+", 8),
];

/// Ctrlと組んで制御文字を送る記号（US配列でShiftなしの文字で名指す）
const CTRL_SYMBOLS: [(&str, &str); 5] = [
    ("space", "\x00"),
    ("[", "\x1b"),
    ("\\", "\x1c"),
    ("]", "\x1d"),
    ("/", "\x1f"),
];

/// Alt（Meta）と組んで`ESC`の後に送る、文字以外の印字できるキー。Alt+`は日本語キーボードでIMEの切り替えに
/// 使うので割り当てない
const META_SYMBOLS: [char; 10] = ['-', '=', '[', ']', '\\', ';', '\'', ',', '.', '/'];

/// 割り当てるキーと送るもの。`apple`ならOptionは文字を打つためのキーなので、Option+文字を
/// Metaにしない。Apple以外ではCtrl+Q・F11・Alt+F4をOS側に残す（nshが割り当てを拒む）
pub(super) fn bindings(apple: bool) -> Vec<(String, KeyBytes)> {
    use KeyBytes::*;
    let fixed = |s: &str| Fixed(s.to_owned());
    let mut out: Vec<(String, KeyBytes)> = vec![
        ("enter".into(), fixed("\r")),
        ("backspace".into(), fixed("\x7f")),
        ("tab".into(), fixed("\t")),
        ("shift+tab".into(), fixed("\x1b[Z")),
        ("escape".into(), fixed("\x1b")),
        ("alt+enter".into(), fixed("\x1b\r")),
        ("alt+backspace".into(), fixed("\x1b\x7f")),
        ("ctrl+backspace".into(), fixed("\x08")),
    ];
    for (key, c) in CURSOR_KEYS {
        out.push((key.into(), Cursor(c)));
    }
    for (key, n) in TILDE_KEYS {
        out.push((key.into(), Fixed(format!("\x1b[{n}~"))));
    }
    for (key, f) in &FUNCTION_KEYS {
        if !apple && *key == "f11" {
            continue;
        }
        let bytes = match f {
            Function::Ss3(c) => format!("\x1bO{c}"),
            Function::Tilde(n) => format!("\x1b[{n}~"),
        };
        out.push(((*key).into(), Fixed(bytes)));
    }
    for (prefix, m) in MODIFIERS {
        for (key, c) in CURSOR_KEYS {
            out.push((format!("{prefix}{key}"), Fixed(format!("\x1b[1;{m}{c}"))));
        }
        for (key, n) in TILDE_KEYS {
            out.push((format!("{prefix}{key}"), Fixed(format!("\x1b[{n};{m}~"))));
        }
        for (key, f) in &FUNCTION_KEYS {
            if !apple && prefix == "alt+" && *key == "f4" {
                continue;
            }
            let bytes = match f {
                Function::Ss3(c) => format!("\x1b[1;{m}{c}"),
                Function::Tilde(n) => format!("\x1b[{n};{m}~"),
            };
            out.push((format!("{prefix}{key}"), Fixed(bytes)));
        }
    }
    for c in 'a'..='z' {
        let ctrl = ((c as u8 - b'a' + 1) as char).to_string();
        if apple || c != 'q' {
            out.push((format!("ctrl+{c}"), Fixed(ctrl.clone())));
        }
        out.push((format!("ctrl+alt+{c}"), Fixed(format!("\x1b{ctrl}"))));
        if !apple {
            out.push((format!("alt+{c}"), Fixed(format!("\x1b{c}"))));
            out.push((
                format!("shift+alt+{c}"),
                Fixed(format!("\x1b{}", c.to_ascii_uppercase())),
            ));
        }
    }
    for (key, bytes) in CTRL_SYMBOLS {
        out.push((format!("ctrl+{key}"), fixed(bytes)));
    }
    if !apple {
        for c in ('0'..='9').chain(META_SYMBOLS) {
            out.push((format!("alt+{c}"), Fixed(format!("\x1b{c}"))));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn send(key: &str, apple: bool, application_cursor: bool) -> Option<String> {
        bindings(apple)
            .into_iter()
            .find(|(k, _)| k == key)
            .map(|(_, b)| b.encode(application_cursor))
    }

    #[test]
    fn arrows_follow_application_cursor_mode() {
        assert_eq!(send("up", false, false).as_deref(), Some("\x1b[A"));
        assert_eq!(send("up", false, true).as_deref(), Some("\x1bOA"));
        // 修飾付きはモードによらない
        assert_eq!(send("ctrl+up", false, true).as_deref(), Some("\x1b[1;5A"));
    }

    #[test]
    fn modified_navigation_and_function_keys() {
        assert_eq!(
            send("shift+end", false, false).as_deref(),
            Some("\x1b[1;2F")
        );
        assert_eq!(send("alt+left", false, false).as_deref(), Some("\x1b[1;3D"));
        assert_eq!(
            send("ctrl+delete", false, false).as_deref(),
            Some("\x1b[3;5~")
        );
        assert_eq!(send("insert", false, false).as_deref(), Some("\x1b[2~"));
        assert_eq!(send("f1", false, false).as_deref(), Some("\x1bOP"));
        assert_eq!(send("shift+f1", false, false).as_deref(), Some("\x1b[1;2P"));
        assert_eq!(send("f5", false, false).as_deref(), Some("\x1b[15~"));
        assert_eq!(
            send("ctrl+f12", false, false).as_deref(),
            Some("\x1b[24;5~")
        );
    }

    #[test]
    fn ctrl_letters_send_control_codes() {
        assert_eq!(send("ctrl+a", false, false).as_deref(), Some("\x01"));
        assert_eq!(send("ctrl+c", false, false).as_deref(), Some("\x03"));
        assert_eq!(send("ctrl+z", false, false).as_deref(), Some("\x1a"));
        assert_eq!(
            send("ctrl+alt+x", false, false).as_deref(),
            Some("\x1b\x18")
        );
        assert_eq!(send("ctrl+[", false, false).as_deref(), Some("\x1b"));
        assert_eq!(send("ctrl+space", false, false).as_deref(), Some("\x00"));
    }

    #[test]
    fn alt_is_meta_except_on_apple() {
        assert_eq!(send("alt+b", false, false).as_deref(), Some("\x1bb"));
        assert_eq!(send("shift+alt+b", false, false).as_deref(), Some("\x1bB"));
        assert_eq!(send("alt+.", false, false).as_deref(), Some("\x1b."));
        assert_eq!(send("alt+b", true, false), None);
        assert_eq!(
            send("alt+backspace", true, false).as_deref(),
            Some("\x1b\x7f")
        );
    }

    #[test]
    fn os_keys_stay_unbound_outside_apple() {
        assert_eq!(send("ctrl+q", false, false), None);
        assert_eq!(send("f11", false, false), None);
        assert!(send("ctrl+q", true, false).is_some());
    }

    #[test]
    fn every_binding_is_a_valid_keystroke() {
        for apple in [false, true] {
            for (key, _) in bindings(apple) {
                let parsed = nsh_core::keymap::Keystroke::parse_with(&key, apple);
                assert!(parsed.is_ok(), "{key}: {parsed:?}");
            }
        }
    }

    #[test]
    fn no_binding_is_reserved_by_the_os() {
        use nsh_core::{keymap::Keystroke, platform::Os};
        for (os, apple) in [(Os::Windows, false), (Os::Linux, false), (Os::MacOs, true)] {
            for (key, _) in bindings(apple) {
                let k = Keystroke::parse_with(&key, apple).unwrap();
                assert_eq!(k.reserved(os), None, "{key} on {os:?}");
            }
        }
    }

    #[test]
    fn every_binding_is_unique() {
        let all = bindings(false);
        let mut keys: Vec<&str> = all.iter().map(|(k, _)| k.as_str()).collect();
        keys.sort_unstable();
        let before = keys.len();
        keys.dedup();
        assert_eq!(before, keys.len());
    }
}
