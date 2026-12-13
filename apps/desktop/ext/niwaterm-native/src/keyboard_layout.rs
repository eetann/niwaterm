//! 文字を、今のキーボード配列でそれを打つキーへ引く。
//!
//! nshのキーの割り当て（`keymap.bind`）は、キーをUS配列での名前で呼ぶ（Windowsでは仮想キーコードを
//! US配列の文字へ読み替える）。JIS配列の`:`キーはUS配列の`;`の位置にあるので、設定の`:`を
//! US配列のつもりで`shift+;`へ割り当てると、JIS配列では押しても効かない。
//! 実際の配列でその文字を打つキーを引き、nshが呼ぶ名前へ直してから割り当てる
//!
//! 詳細: docs/known-issues/nsh-keymap-names-keys-by-us-layout.md

/// 文字`ch`を今の配列で打つキーの、US配列での名前とShiftが要るか。
/// Ctrl・Altが要る文字、打てない文字、nshが名前を持たないキー（JIS配列の`ろ`など）はNone
#[cfg(windows)]
pub fn key_for_char(ch: char) -> Option<(char, bool)> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::VkKeyScanW;
    let mut units = [0u16; 2];
    let [unit] = ch.encode_utf16(&mut units) else {
        return None;
    };
    // SAFETY: 文字を渡して、それを打つ仮想キーコードとShift等の状態を受け取るだけ
    let scan = unsafe { VkKeyScanW(*unit) };
    if scan == -1 {
        return None;
    }
    let vk = (scan as u16) & 0xff;
    let state = ((scan as u16) >> 8) & 0xff;
    // Shift以外（Ctrl・Alt・かな）が要る文字は、nshのキーの名前では表せない
    if state & !0x01 != 0 {
        return None;
    }
    Some((us_name_of_virtual_key(vk)?, state & 0x01 != 0))
}

#[cfg(not(windows))]
pub fn key_for_char(_: char) -> Option<(char, bool)> {
    None
}

/// 文字を打つキーの仮想キーコードを、nshが呼ぶUS配列での文字へ（nsh-coreの`Key::from_virtual_key`と同じ表）
#[cfg_attr(not(windows), allow(dead_code))]
fn us_name_of_virtual_key(vk: u16) -> Option<char> {
    Some(match vk {
        0x30..=0x39 => char::from(vk as u8),
        0x41..=0x5A => char::from(vk as u8).to_ascii_lowercase(),
        0xBA => ';',
        0xBB => '=',
        0xBC => ',',
        0xBD => '-',
        0xBE => '.',
        0xBF => '/',
        0xC0 => '`',
        0xDB => '[',
        0xDC => '\\',
        0xDD => ']',
        0xDE => '\'',
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::us_name_of_virtual_key;

    #[test]
    fn names_keys_by_the_us_layout() {
        // JIS配列の`:`キーと`@`キー
        assert_eq!(us_name_of_virtual_key(0xBA), Some(';'));
        assert_eq!(us_name_of_virtual_key(0xC0), Some('`'));
        assert_eq!(us_name_of_virtual_key(0x44), Some('d'));
        assert_eq!(us_name_of_virtual_key(0x35), Some('5'));
    }

    #[test]
    fn has_no_name_for_keys_nsh_cannot_bind() {
        // JIS配列の`ろ`キー（VK_OEM_102）
        assert_eq!(us_name_of_virtual_key(0xE2), None);
    }
}
