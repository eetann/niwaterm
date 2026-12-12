//! 右端のスクロールバーの寸法。つまみの位置は履歴（`vt::History`）から決める。

use crate::vt::History;

/// スクロールバーの幅（ポイント）。この幅の中の押下はつまみの操作になる
pub(super) const WIDTH: f32 = 10.0;
/// つまみの最小の高さ。履歴が長くても掴める大きさを残す
const MIN_THUMB: f32 = 24.0;

/// つまみの上端と高さ。スクロールできる行が無ければNone
pub(super) fn thumb(h: History, track: f32) -> Option<(f32, f32)> {
    if h.total <= h.len || track <= 0.0 {
        return None;
    }
    let height = (track * h.len as f32 / h.total as f32)
        .max(MIN_THUMB)
        .min(track);
    let max_offset = (h.total - h.len) as f32;
    let top = (track - height) * (h.offset as f32 / max_offset).clamp(0.0, 1.0);
    Some((top, height))
}

/// つまみの上端をトラックの`top`へ置いたときの、ビューポートの先頭行
pub(super) fn row_at(h: History, track: f32, top: f32) -> u64 {
    let Some((_, height)) = thumb(h, track) else {
        return 0;
    };
    let room = track - height;
    if room <= 0.0 {
        return 0;
    }
    let ratio = (top / room).clamp(0.0, 1.0);
    (ratio * (h.total - h.len) as f32).round() as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    fn h(total: u64, offset: u64, len: u64) -> History {
        History { total, offset, len }
    }

    #[test]
    fn no_thumb_without_scrollback() {
        assert_eq!(thumb(h(24, 0, 24), 480.0), None);
    }

    #[test]
    fn thumb_follows_offset() {
        // 半分の行を見せていれば高さも半分
        assert_eq!(thumb(h(48, 0, 24), 480.0), Some((0.0, 240.0)));
        assert_eq!(thumb(h(48, 24, 24), 480.0), Some((240.0, 240.0)));
        assert_eq!(thumb(h(48, 12, 24), 480.0), Some((120.0, 240.0)));
    }

    #[test]
    fn long_history_keeps_minimum_thumb() {
        let (top, height) = thumb(h(100_000, 100_000 - 24, 24), 480.0).unwrap();
        assert_eq!(height, MIN_THUMB);
        assert_eq!(top, 480.0 - MIN_THUMB);
    }

    #[test]
    fn row_at_is_inverse_of_thumb() {
        let hist = h(1000, 0, 24);
        for offset in [0, 100, 500, 976] {
            let (top, _) = thumb(h(1000, offset, 24), 480.0).unwrap();
            assert_eq!(row_at(hist, 480.0, top), offset);
        }
        assert_eq!(row_at(hist, 480.0, -50.0), 0);
        assert_eq!(row_at(hist, 480.0, 9999.0), 976);
    }
}
