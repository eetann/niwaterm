//! マウスでの選択範囲の計算。位置は履歴座標の（桁, 行）で、範囲は両端を含む。

use crate::vt::{self, CellWidth};

pub(super) type Pos = (u16, u64);

/// ドラッグで広げる単位。ダブルクリックで単語、トリプルクリックで行
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Unit {
    Cell,
    Word,
    Line,
}

impl Unit {
    pub(super) fn from_clicks(clicks: u32) -> Self {
        match clicks {
            0 | 1 => Self::Cell,
            2 => Self::Word,
            _ => Self::Line,
        }
    }
}

/// 単語を区切る文字。空白に加え、パスやURLの一部としては使われにくい括弧・引用符などで区切る
fn is_separator(text: &str) -> bool {
    text.chars().all(|c| {
        c.is_whitespace()
            || matches!(
                c,
                '\0' | '"'
                    | '\''
                    | '`'
                    | '('
                    | ')'
                    | '['
                    | ']'
                    | '{'
                    | '}'
                    | '<'
                    | '>'
                    | '|'
                    | ','
                    | ';'
                    | '│'
            )
    })
}

fn cell_text(line: &vt::Line, x: usize) -> &str {
    line.cells.get(x).map_or("", |c| line.cell_text(c))
}

/// 全角文字の右半分（spacer tail）なら左半分へ寄せる
fn head_of_wide(line: &vt::Line, x: u16) -> u16 {
    match line.cells.get(usize::from(x)).map(|c| c.width) {
        Some(CellWidth::SpacerTail) if x > 0 => x - 1,
        _ => x,
    }
}

/// 全角文字の左半分なら右半分まで含める
fn tail_of_wide(line: &vt::Line, x: u16) -> u16 {
    match line.cells.get(usize::from(x)).map(|c| c.width) {
        Some(CellWidth::Wide) => x + 1,
        _ => x,
    }
}

/// `col`を含む単語の桁の範囲。区切り文字の上なら、同じ区切り文字が続く範囲
pub(super) fn word_bounds(line: &vt::Line, col: u16) -> (u16, u16) {
    let len = line.cells.len();
    let col = usize::from(head_of_wide(line, col));
    if col >= len {
        return (col as u16, col as u16);
    }
    let class = |x: usize| {
        let t = cell_text(line, x);
        // 全角の右半分は左半分と同じ単語に入れる
        if line.cells[x].width == CellWidth::SpacerTail {
            None
        } else {
            Some(is_separator(t).then(|| t.to_owned()))
        }
    };
    let Some(target) = class(col) else {
        return (col as u16, col as u16);
    };
    let same = |x: usize| class(x).is_none_or(|c| c == target);
    let mut start = col;
    while start > 0 && same(start - 1) {
        start -= 1;
    }
    let mut end = col;
    while end + 1 < len && same(end + 1) {
        end += 1;
    }
    (start as u16, end as u16)
}

/// 押した位置（またはドラッグ中の位置）を単位に合わせて広げた範囲。`line`はその行
pub(super) fn expand(unit: Unit, at: Pos, line: Option<&vt::Line>, cols: u16) -> (Pos, Pos) {
    let (col, row) = at;
    match (unit, line) {
        (Unit::Line, _) => ((0, row), (cols.saturating_sub(1), row)),
        (Unit::Word, Some(line)) => {
            let (s, e) = word_bounds(line, col);
            ((s, row), (e, row))
        }
        (Unit::Cell, Some(line)) => (
            (head_of_wide(line, col), row),
            (tail_of_wide(line, col), row),
        ),
        _ => (at, at),
    }
}

fn min_pos(a: Pos, b: Pos) -> Pos {
    if (a.1, a.0) <= (b.1, b.0) { a } else { b }
}

fn max_pos(a: Pos, b: Pos) -> Pos {
    if (a.1, a.0) >= (b.1, b.0) { a } else { b }
}

/// 押した位置の範囲と今の位置の範囲を合わせた選択範囲
pub(super) fn span(origin: (Pos, Pos), head: (Pos, Pos), rectangle: bool) -> (Pos, Pos) {
    if rectangle {
        let (a, b) = (origin.0, head.1);
        return ((a.0.min(b.0), a.1.min(b.1)), (a.0.max(b.0), a.1.max(b.1)));
    }
    (min_pos(origin.0, head.0), max_pos(origin.1, head.1))
}

/// 選択範囲のうち`row`行目に掛かる桁の範囲
pub(super) fn columns_on_row(
    (start, end): (Pos, Pos),
    rectangle: bool,
    row: u64,
    cols: u16,
) -> Option<(u16, u16)> {
    if row < start.1 || row > end.1 || cols == 0 {
        return None;
    }
    if rectangle {
        return Some((start.0, end.0.min(cols - 1)));
    }
    let from = if row == start.1 { start.0 } else { 0 };
    let to = if row == end.1 { end.0 } else { cols - 1 };
    (from <= to).then_some((from, to.min(cols - 1)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// テスト用の行。全角は`Wide`＋`SpacerTail`の2セルにする
    fn line(text: &str) -> vt::Line {
        let mut out = vt::Line::default();
        for ch in text.chars() {
            let start = out.text.len() as u32;
            out.text.push(ch);
            let end = out.text.len() as u32;
            let wide = ch > '\u{2e80}';
            out.cells.push(vt::Cell {
                text: (start, end),
                width: if wide {
                    CellWidth::Wide
                } else {
                    CellWidth::Narrow
                },
                ..Default::default()
            });
            if wide {
                out.cells.push(vt::Cell {
                    text: (end, end),
                    width: CellWidth::SpacerTail,
                    ..Default::default()
                });
            }
        }
        out
    }

    #[test]
    fn word_stops_at_spaces_and_brackets() {
        let l = line("ls (src/main.rs) end");
        assert_eq!(word_bounds(&l, 6), (4, 14));
        assert_eq!(word_bounds(&l, 0), (0, 1));
        // 空白の上は空白の続く範囲
        assert_eq!(word_bounds(&l, 2), (2, 2));
    }

    #[test]
    fn word_keeps_wide_characters_together() {
        let l = line("echo 日本語 x");
        // 「本」の右半分から押しても単語全体
        assert_eq!(word_bounds(&l, 8), (5, 10));
    }

    #[test]
    fn cell_unit_covers_both_halves_of_wide_char() {
        let l = line("a日b");
        assert_eq!(expand(Unit::Cell, (2, 3), Some(&l), 10), ((1, 3), (2, 3)));
        assert_eq!(expand(Unit::Cell, (1, 3), Some(&l), 10), ((1, 3), (2, 3)));
    }

    #[test]
    fn line_unit_covers_whole_row() {
        assert_eq!(expand(Unit::Line, (5, 7), None, 80), ((0, 7), (79, 7)));
    }

    #[test]
    fn span_orders_backward_drags() {
        let origin = ((10, 5), (10, 5));
        let head = ((3, 2), (3, 2));
        assert_eq!(span(origin, head, false), ((3, 2), (10, 5)));
        // 単語単位なら押した単語は必ず含む
        let origin = ((4, 5), (8, 5));
        let head = ((6, 5), (6, 5));
        assert_eq!(span(origin, head, false), ((4, 5), (8, 5)));
    }

    #[test]
    fn columns_on_each_row() {
        let s = ((5, 2), (3, 4));
        assert_eq!(columns_on_row(s, false, 1, 80), None);
        assert_eq!(columns_on_row(s, false, 2, 80), Some((5, 79)));
        assert_eq!(columns_on_row(s, false, 3, 80), Some((0, 79)));
        assert_eq!(columns_on_row(s, false, 4, 80), Some((0, 3)));
        assert_eq!(columns_on_row(s, false, 5, 80), None);
    }

    #[test]
    fn rectangle_selection() {
        let s = span(((8, 2), (8, 2)), ((3, 5), (3, 5)), true);
        assert_eq!(s, ((3, 2), (8, 5)));
        assert_eq!(columns_on_row(s, true, 4, 80), Some((3, 8)));
    }
}
