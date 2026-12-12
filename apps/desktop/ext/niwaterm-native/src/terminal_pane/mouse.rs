//! nshのマウス・ホイールのイベントを、`vt`のマウス操作とスクロール量へ写す。

use nsh_core::{keymap::Modifiers, prelude::*};

use crate::vt;

/// 1回のホイールイベントでアプリへ送るホイール操作の上限。トラックパッドの慣性で大きな移動量が
/// 一度に届いても、数十行ぶんの押下を投げ込まない
pub(super) const MAX_WHEEL_REPORTS: i32 = 10;

pub(super) fn mods(m: &Modifiers) -> vt::Mods {
    vt::Mods {
        shift: m.shift,
        ctrl: m.ctrl,
        alt: m.alt,
        super_: m.cmd,
    }
}

/// 戻る・進むのボタンはマウスレポートに割り当てが無い
pub(super) fn button(b: MouseButton) -> Option<vt::MouseButton> {
    match b {
        MouseButton::Left => Some(vt::MouseButton::Left),
        MouseButton::Right => Some(vt::MouseButton::Right),
        MouseButton::Middle => Some(vt::MouseButton::Middle),
        _ => None,
    }
}

/// ホイールの移動量を行数（下が正）へ直し、端数を`carry`へ持ち越す。
/// 細かく届くトラックパッドの移動量を毎回丸めると、ゆっくり動かしたときに1行も進まない
pub(super) fn wheel_lines(delta: &WheelDelta, line_height: f32, carry: &mut f32) -> i32 {
    let lines = match delta {
        WheelDelta::Lines(d) => d.y * 3.0,
        WheelDelta::Points(d) => d.y.0 / line_height,
    };
    let total = *carry + lines;
    let whole = total.trunc();
    *carry = total - whole;
    whole as i32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notches_scroll_three_lines() {
        let mut carry = 0.0;
        let d = WheelDelta::Lines(Point::new(0.0, -1.0));
        assert_eq!(wheel_lines(&d, 19.0, &mut carry), -3);
        assert_eq!(carry, 0.0);
    }

    #[test]
    fn small_point_deltas_add_up() {
        let mut carry = 0.0;
        let d = WheelDelta::Points(Point::new(px(0.0), px(7.0)));
        assert_eq!(wheel_lines(&d, 19.0, &mut carry), 0);
        assert_eq!(wheel_lines(&d, 19.0, &mut carry), 0);
        assert_eq!(wheel_lines(&d, 19.0, &mut carry), 1);
    }
}
