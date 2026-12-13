//! `Frame`をCanvasへセル単位で描く。
//!
//! 文字はセルの位置へ置き、フォントの送り幅には頼らない（全角は2セルの中央、ASCII以外の1セル文字は
//! 1セルの中央）。ブロック要素は矩形で塗り、罫線は行の高さいっぱいへ縦に伸ばす。

use nsh_core::{
    canvas::{CanvasTextAlign, CanvasTextBaseline},
    geometry::ScaledPixels,
    prelude::*,
};

use crate::vt::{self, CellWidth, CursorShape, Frame, Rgb};

/// キャンバスの`font`。`family`はCSSのfont-familyの並び（`"HackGen Console NF", Menlo`）のまま渡す
pub(super) fn font_css(size: f32, bold: bool, italic: bool, family: &str) -> String {
    format!(
        "{}{}{}px {}",
        if italic { "italic " } else { "" },
        if bold { "bold " } else { "" },
        size,
        family
    )
}

fn hsla(c: Rgb) -> Hsla {
    nsh_core::color::rgb((c.r as u32) << 16 | (c.g as u32) << 8 | c.b as u32).into()
}

/// 矩形で塗るブロック要素（U+2580〜U+259F）。セル内の位置を(左, 上, 右, 下)の比率で返す。
/// 濃淡（░▒▓）は不透明度で表す
/// セル内の矩形（左, 上, 右, 下の比率）
type CellRects = &'static [(f32, f32, f32, f32)];

fn block_rects(c: char) -> Option<(CellRects, f32)> {
    const FULL: CellRects = &[(0.0, 0.0, 1.0, 1.0)];
    let r: CellRects = match c {
        '▀' => &[(0.0, 0.0, 1.0, 0.5)],
        '▄' => &[(0.0, 0.5, 1.0, 1.0)],
        '█' => FULL,
        '▌' => &[(0.0, 0.0, 0.5, 1.0)],
        '▐' => &[(0.5, 0.0, 1.0, 1.0)],
        '▖' => &[(0.0, 0.5, 0.5, 1.0)],
        '▗' => &[(0.5, 0.5, 1.0, 1.0)],
        '▘' => &[(0.0, 0.0, 0.5, 0.5)],
        '▝' => &[(0.5, 0.0, 1.0, 0.5)],
        '▙' => &[(0.0, 0.0, 0.5, 1.0), (0.5, 0.5, 1.0, 1.0)],
        '▚' => &[(0.0, 0.0, 0.5, 0.5), (0.5, 0.5, 1.0, 1.0)],
        '▛' => &[(0.0, 0.0, 1.0, 0.5), (0.0, 0.5, 0.5, 1.0)],
        '▜' => &[(0.0, 0.0, 1.0, 0.5), (0.5, 0.5, 1.0, 1.0)],
        '▞' => &[(0.5, 0.0, 1.0, 0.5), (0.0, 0.5, 0.5, 1.0)],
        '▟' => &[(0.5, 0.0, 1.0, 1.0), (0.0, 0.5, 0.5, 1.0)],
        '░' => return Some((FULL, 0.25)),
        '▒' => return Some((FULL, 0.5)),
        '▓' => return Some((FULL, 0.75)),
        _ => return None,
    };
    Some((r, 1.0))
}

fn is_box_drawing(c: char) -> bool {
    ('\u{2500}'..='\u{257f}').contains(&c)
}

/// セルの文字色・背景色。反転（SGR 7）は既定の色も含めて入れ替える
fn cell_colors(frame: &Frame, cell: &vt::Cell) -> (Rgb, Option<Rgb>) {
    if cell.style.inverse {
        (
            cell.bg.unwrap_or(frame.background),
            Some(cell.fg.unwrap_or(frame.foreground)),
        )
    } else {
        (cell.fg.unwrap_or(frame.foreground), cell.bg)
    }
}

/// 端を整数の座標へ丸めて塗る。セル幅は小数なので、そのまま塗ると隣り合う矩形の境目が
/// アンチエイリアスで薄くなり、ブロック文字や背景に縦の継ぎ目が出る
fn fill_snapped(p: Painter, x0: f32, y0: f32, x1: f32, y1: f32) -> Painter {
    let (x0, y0, x1, y1) = (x0.round(), y0.round(), x1.round(), y1.round());
    p.fill_rect(x0, y0, x1 - x0, y1 - y0)
}

/// 描画に使う寸法（ポイント）
pub(super) struct Metrics<'a> {
    /// セルの幅
    pub cw: f32,
    /// 行の高さ
    pub lh: f32,
    /// 罫線のグリフの高さ。行の高さへ伸ばす倍率に使う
    pub glyph_height: f32,
    pub font_size: f32,
    pub font_family: &'a str,
    /// 既定の地の色の不透明度。色を指定されたセルの地には掛けない
    pub background_alpha: f32,
    /// キャンバス全体の大きさ。グリッドの外（右端のスクロールバー・下の余り）も地の色で塗る
    pub width: f32,
    pub height: f32,
    /// 選択範囲を塗る色。Noneなら前景色
    pub selection: Option<Rgb>,
    /// コピーモードの検索に一致した箇所を塗る色。Noneならカーソルの色
    pub search_hit: Option<Rgb>,
}

/// 文字の上に重ねる印（ビューポートの行ごと）
pub(super) struct Marks<'a> {
    /// 選択範囲の両端の桁
    pub selected: &'a [Option<(u16, u16)>],
    /// コピーモードの検索に一致した箇所の両端の桁
    pub matched: &'a [Vec<(u16, u16)>],
    /// コピーモードのカーソル（桁, 行）。コピーモードでなければNone
    pub copy_cursor: Option<(u16, u16)>,
    /// 下線を引く平文のリンク（行, 開始桁, 終了桁）。終了桁は含まない
    pub link: Option<(u16, u16, u16)>,
}

pub(super) fn draw(
    frame: &Frame,
    marks: &Marks<'_>,
    composition: &str,
    images: &[ImageDraw],
    focused: bool,
    m: &Metrics<'_>,
) -> Painter {
    let Marks {
        selected,
        matched,
        copy_cursor,
        link,
    } = *marks;
    let (cw, lh, glyph_height) = (m.cw, m.lh, m.glyph_height);
    let mut base = hsla(frame.background);
    base.a = m.background_alpha;
    let mut p = Painter::new()
        .fill_color(base)
        .fill_rect(0.0, 0.0, m.width, m.height)
        .text_baseline(CanvasTextBaseline::Middle);

    // 背景（同じ色の続くセルはまとめて塗る）
    for (y, line) in frame.lines.iter().enumerate() {
        let top = y as f32 * lh;
        let mut run: Option<(usize, Rgb)> = None;
        for (x, cell) in line
            .cells
            .iter()
            .chain(std::iter::once(&vt::Cell::default()))
            .enumerate()
        {
            let bg = if x < line.cells.len() {
                cell_colors(frame, cell).1
            } else {
                None
            };
            if let Some((start, color)) = run
                && bg != Some(color)
            {
                p = fill_snapped(
                    p.fill_color(hsla(color)),
                    start as f32 * cw,
                    top,
                    x as f32 * cw,
                    top + lh,
                );
                run = None;
            }
            if run.is_none()
                && let Some(color) = bg
            {
                run = Some((x, color));
            }
        }
    }

    // 文字の下に置く画像（Kitty graphicsのzが負）
    p = draw_images(p, images.iter().filter(|i| i.placement.z < 0), m);

    // コピーモードの検索に一致した箇所（選択と区別できる色を薄く重ねる）
    let mut match_color = hsla(
        m.search_hit
            .unwrap_or(frame.cursor_color.unwrap_or(frame.foreground)),
    );
    match_color.a = 0.35;
    for (y, ranges) in matched.iter().enumerate() {
        let top = y as f32 * lh;
        for (from, to) in ranges {
            p = p.fill_color(match_color).fill_rect(
                f32::from(*from) * cw,
                top,
                f32::from(to - from + 1) * cw,
                lh,
            );
        }
    }

    // 選択範囲（文字より先に、テーマの強調色を薄く重ねる）
    for (y, cols) in selected.iter().enumerate() {
        if let Some((from, to)) = cols {
            let mut c = hsla(m.selection.unwrap_or(frame.foreground));
            c.a = 0.3;
            let top = y as f32 * lh;
            p = p.fill_color(c).fill_rect(
                f32::from(*from) * cw,
                top,
                f32::from(to - from + 1) * cw,
                lh,
            );
        }
    }

    // カーソル（ブロックは文字より先に塗り、上の文字を背景色で描く）
    // コピーモード中は、端末のカーソルの代わりにコピーモードのカーソルをブロックで描く
    let copying = copy_cursor.is_some();
    let position = if copying {
        copy_cursor
    } else {
        frame.cursor.position.filter(|_| frame.cursor.visible)
    };
    let cursor = position.map(|(x, y)| {
        let wide = frame
            .lines
            .get(y as usize)
            .and_then(|l| l.cells.get(x as usize))
            .is_some_and(|c| c.width == CellWidth::Wide);
        (x, y, if wide { 2.0 } else { 1.0 })
    });
    let cursor_color = frame.cursor_color.unwrap_or(frame.foreground);
    let shape = if copying {
        CursorShape::Block
    } else {
        frame.cursor.shape
    };
    let focused = focused || copying;
    let block_cursor = focused && shape == CursorShape::Block;
    if let Some((x, y, w)) = cursor {
        let (left, top) = (x as f32 * cw, y as f32 * lh);
        p = p.fill_color(hsla(cursor_color));
        p = match (focused, shape) {
            (true, CursorShape::Block) => p.fill_rect(left, top, cw * w, lh),
            (true, CursorShape::Bar) => p.fill_rect(left, top, 2.0, lh),
            (true, CursorShape::Underline) => p.fill_rect(left, top + lh - 2.0, cw * w, 2.0),
            _ => p
                .stroke_color(hsla(cursor_color))
                .line_width(1.0)
                .stroke_rect(Bounds::new(
                    point(px(left + 0.5), px(top + 0.5)),
                    size(px(cw * w - 1.0), px(lh - 1.0)),
                )),
        };
    }

    // 文字
    let mid = lh / 2.0;
    let box_scale = if glyph_height > 0.0 {
        lh / glyph_height
    } else {
        1.0
    };
    for (y, line) in frame.lines.iter().enumerate() {
        let center_y = y as f32 * lh + mid;
        let mut x = 0usize;
        while x < line.cells.len() {
            let cell = &line.cells[x];
            let text = line.cell_text(cell);
            if text.is_empty() || cell.style.invisible {
                x += 1;
                continue;
            }
            let on_cursor = block_cursor
                && cursor.is_some_and(|(cx, cy, _)| cx as usize == x && cy as usize == y);
            let (fg, _) = cell_colors(frame, cell);
            let fg = if on_cursor { frame.background } else { fg };
            p = p
                .font(&font_css(
                    m.font_size,
                    cell.style.bold,
                    cell.style.italic,
                    m.font_family,
                ))
                .fill_color(hsla(fg))
                .global_alpha(if cell.style.faint { 0.6 } else { 1.0 });
            let left = x as f32 * cw;
            let first = text.chars().next().unwrap_or(' ');

            if let Some((rects, alpha)) = block_rects(first) {
                p = p.global_alpha(alpha);
                for (l, t, r, b) in rects {
                    p = fill_snapped(
                        p,
                        left + l * cw,
                        y as f32 * lh + t * lh,
                        left + r * cw,
                        y as f32 * lh + b * lh,
                    );
                }
                p = p.global_alpha(1.0);
                x += 1;
                continue;
            }

            if is_box_drawing(first) {
                // フォントの罫線は行間の分だけ上下が欠けるので、行の高さいっぱいへ縦に伸ばす
                p = p
                    .save()
                    .translate(left + cw / 2.0, center_y)
                    .scale(1.0, box_scale)
                    .text_align(CanvasTextAlign::Center)
                    .fill_text(text, 0.0, 0.0)
                    .restore()
                    .text_baseline(CanvasTextBaseline::Middle);
                x += 1;
                continue;
            }

            if cell.width == CellWidth::Wide {
                p = p
                    .text_align(CanvasTextAlign::Center)
                    .fill_text(text, left + cw, center_y);
                x += 2;
                continue;
            }

            if !text.is_ascii() || on_cursor {
                p = p.text_align(CanvasTextAlign::Center).fill_text(
                    text,
                    left + cw / 2.0,
                    center_y,
                );
                x += 1;
                continue;
            }

            // 同じ見た目のASCIIが続く間は1回で描く（等幅フォントなのでセルからずれない）
            let mut run = String::from(text);
            let mut end = x + 1;
            while let Some(next) = line.cells.get(end) {
                let t = line.cell_text(next);
                let next_on_cursor = block_cursor
                    && cursor.is_some_and(|(cx, cy, _)| cx as usize == end && cy as usize == y);
                if next.width != CellWidth::Narrow
                    || next.style != cell.style
                    || next.fg != cell.fg
                    || next.bg != cell.bg
                    || !t.is_ascii()
                    || next_on_cursor
                {
                    break;
                }
                run.push_str(if t.is_empty() { " " } else { t });
                end += 1;
            }
            p = p
                .text_align(CanvasTextAlign::Left)
                .fill_text(run.trim_end(), left, center_y);
            x = end;
        }
    }

    // 下線・取り消し線
    let on_link = |x: usize, y: usize| {
        link.is_some_and(|(row, start, end)| {
            y == usize::from(row) && (usize::from(start)..usize::from(end)).contains(&x)
        })
    };
    for (y, line) in frame.lines.iter().enumerate() {
        let top = y as f32 * lh;
        for (x, cell) in line.cells.iter().enumerate() {
            let linked = cell.hyperlink.is_some() || on_link(x, y);
            if cell.style.underline == 0 && !cell.style.strikethrough && !linked {
                continue;
            }
            let (fg, _) = cell_colors(frame, cell);
            p = p.global_alpha(1.0).fill_color(hsla(fg));
            if cell.style.underline != 0 || linked {
                p = p.fill_rect(x as f32 * cw, top + lh - 3.0, cw, 1.0);
            }
            if cell.style.strikethrough {
                p = p.fill_rect(x as f32 * cw, top + mid, cw, 1.0);
            }
        }
    }
    p = draw_images(p, images.iter().filter(|i| i.placement.z >= 0), m);
    draw_composition(p, frame, composition, m)
}

/// 描くKitty graphicsの画像1つ。`uri`は画像のdata URI
pub(super) struct ImageDraw<'a> {
    pub uri: &'a str,
    pub placement: &'a vt::KittyPlacement,
}

/// 画像を配置の位置へ描く。配置の画素はセルの寸法（`Metrics`の`cw`・`lh`を丸めたもの）で数えている
fn draw_images<'a>(
    mut p: Painter,
    images: impl Iterator<Item = &'a ImageDraw<'a>>,
    m: &Metrics<'_>,
) -> Painter {
    let sx = m.cw / m.cw.round().max(1.0);
    let sy = m.lh / m.lh.round().max(1.0);
    for i in images {
        let pl = i.placement;
        let left = pl.col as f32 * m.cw + pl.x_offset as f32 * sx;
        let top = pl.row as f32 * m.lh + pl.y_offset as f32 * sy;
        let (x, y, w, h) = pl.source;
        let source = Bounds::new(
            point(ScaledPixels(x as f32), ScaledPixels(y as f32)),
            size(ScaledPixels(w as f32), ScaledPixels(h as f32)),
        );
        let dest = Bounds::new(
            point(px(left), px(top)),
            size(px(pl.width as f32 * sx), px(pl.height as f32 * sy)),
        );
        p = p.draw_image_part(i.uri, Some(source), dest);
    }
    p
}

/// IMEで変換中の文字。カーソルの位置から、地の色で塗った上に下線付きで重ねる。
/// 全角はセル2つ、それ以外は1つに置き、端末の文字と桁を揃える
fn draw_composition(mut p: Painter, frame: &Frame, text: &str, m: &Metrics<'_>) -> Painter {
    let (cw, lh) = (m.cw, m.lh);
    let Some((x, y)) = frame.cursor.position else {
        return p;
    };
    if text.is_empty() {
        return p;
    }
    let font = font_css(m.font_size, false, false, m.font_family);
    let top = y as f32 * lh;
    let mut left = x as f32 * cw;
    p = p.font(&font).text_align(CanvasTextAlign::Center);
    for ch in text.chars() {
        let s = ch.to_string();
        let cells = unicode_width::UnicodeWidthChar::width(ch)
            .unwrap_or(1)
            .clamp(1, 2) as f32;
        let w = cells * cw;
        p = p
            .fill_color(hsla(frame.background))
            .fill_rect(left, top, w, lh)
            .fill_color(hsla(frame.foreground))
            .fill_text(&s, left + w / 2.0, top + lh / 2.0)
            .fill_rect(left, top + lh - 2.0, w, 1.0);
        left += w;
    }
    p
}

/// 右端のスクロールバーのつまみ。前景色を薄くして塗る
pub(super) fn scrollbar(
    p: Painter,
    fg: Rgb,
    left: f32,
    top: f32,
    width: f32,
    height: f32,
) -> Painter {
    let mut c = hsla(fg);
    c.a = 0.35;
    p.fill_color(c)
        .fill_rect(left + 2.0, top, width - 4.0, height)
}
