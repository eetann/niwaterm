//! 端末の既定の色（テーマ）。設定の`appearance`から作って[`super::Terminal::set_default_colors`]へ渡す。

use super::Rgb;

/// 端末の既定の色
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DefaultColors {
    pub foreground: Rgb,
    pub background: Rgb,
    pub cursor: Option<Rgb>,
    /// 256色。0〜15はテーマのANSI色、16〜255は[`xterm_palette`]の値
    pub palette: [Rgb; 256],
}

impl DefaultColors {
    /// 16色を与え、16〜255をxtermの色で埋める
    pub fn new(foreground: Rgb, background: Rgb, cursor: Option<Rgb>, ansi: &[Rgb; 16]) -> Self {
        let mut palette = xterm_palette();
        palette[..16].copy_from_slice(ansi);
        Self {
            foreground,
            background,
            cursor,
            palette,
        }
    }
}

/// xtermの256色。16〜231は6x6x6の色の立方体、232〜255は灰色の24段階
pub fn xterm_palette() -> [Rgb; 256] {
    const BASE16: [(u8, u8, u8); 16] = [
        (0x00, 0x00, 0x00),
        (0xcd, 0x00, 0x00),
        (0x00, 0xcd, 0x00),
        (0xcd, 0xcd, 0x00),
        (0x00, 0x00, 0xee),
        (0xcd, 0x00, 0xcd),
        (0x00, 0xcd, 0xcd),
        (0xe5, 0xe5, 0xe5),
        (0x7f, 0x7f, 0x7f),
        (0xff, 0x00, 0x00),
        (0x00, 0xff, 0x00),
        (0xff, 0xff, 0x00),
        (0x5c, 0x5c, 0xff),
        (0xff, 0x00, 0xff),
        (0x00, 0xff, 0xff),
        (0xff, 0xff, 0xff),
    ];
    const STEPS: [u8; 6] = [0x00, 0x5f, 0x87, 0xaf, 0xd7, 0xff];
    let mut palette = [Rgb::default(); 256];
    for (i, (r, g, b)) in BASE16.iter().enumerate() {
        palette[i] = Rgb {
            r: *r,
            g: *g,
            b: *b,
        };
    }
    for i in 0..216 {
        palette[16 + i] = Rgb {
            r: STEPS[i / 36],
            g: STEPS[(i / 6) % 6],
            b: STEPS[i % 6],
        };
    }
    for i in 0..24u8 {
        let v = 8 + i * 10;
        palette[232 + usize::from(i)] = Rgb { r: v, g: v, b: v };
    }
    palette
}

/// `#rrggbb`・`#rgb`・`#rrggbbaa`（不透明度は捨てる）を読む。それ以外の書き方はNone
pub fn parse_hex(text: &str) -> Option<Rgb> {
    let hex = text.trim().strip_prefix('#')?;
    let digits: Vec<u8> = hex
        .chars()
        .map(|c| c.to_digit(16).map(|d| d as u8))
        .collect::<Option<_>>()?;
    match digits.as_slice() {
        [r, g, b] => Some(Rgb {
            r: r * 17,
            g: g * 17,
            b: b * 17,
        }),
        [r1, r2, g1, g2, b1, b2] | [r1, r2, g1, g2, b1, b2, _, _] => Some(Rgb {
            r: r1 * 16 + r2,
            g: g1 * 16 + g2,
            b: b1 * 16 + b2,
        }),
        _ => None,
    }
}
