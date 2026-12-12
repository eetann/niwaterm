//! 方式B: ビューポートの`Frame`をCanvasへセル単位で描く。
//!
//! 文字はセルの位置へ置き、フォントの送り幅には頼らない（全角は2セルの中央、ASCII以外の1セル文字は
//! 1セルの中央）。ブロック要素は矩形で塗り、罫線は行の高さいっぱいへ縦に伸ばす。

use std::{cell::RefCell, rc::Rc};

use nsh_base::input;
use nsh_core::{
    canvas::{CanvasTextAlign, CanvasTextBaseline},
    keymap::When,
    prelude::*,
};

use super::{
    EventQueue, FONT_FAMILY, FONT_SIZE, LINE_HEIGHT, new_terminal, spawn_pty, take_events,
};
use crate::pty::{Pty, PtySize};
use crate::vt::{self, CellWidth, CursorShape, Frame, Rgb, Scroll};

struct Session {
    term: vt::Terminal,
    queue: EventQueue,
    pty: Option<Pty>,
}

impl Session {
    fn feed(&mut self, data: &[u8]) {
        self.term.write(data);
        for e in take_events(&self.queue) {
            if let vt::Event::WritePty(bytes) = e
                && let Some(p) = &self.pty
            {
                p.write(&bytes);
            }
        }
    }

    fn send(&self, data: &str) {
        if let Some(p) = &self.pty
            && !data.is_empty()
        {
            p.write(data.as_bytes());
        }
    }
}

fn font_css(bold: bool, italic: bool) -> String {
    format!(
        "{}{}{}px '{}'",
        if italic { "italic " } else { "" },
        if bold { "bold " } else { "" },
        FONT_SIZE,
        FONT_FAMILY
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

fn draw(frame: &Frame, cw: f32, lh: f32, focused: bool, glyph_height: f32) -> Painter {
    let mut p = Painter::new()
        .fill_color(hsla(frame.background))
        .fill_rect(0.0, 0.0, cw * frame.cols as f32, lh * frame.rows as f32)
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

    // カーソル（ブロックは文字より先に塗り、上の文字を背景色で描く）
    let cursor = frame
        .cursor
        .position
        .filter(|_| frame.cursor.visible)
        .map(|(x, y)| {
            let wide = frame
                .lines
                .get(y as usize)
                .and_then(|l| l.cells.get(x as usize))
                .is_some_and(|c| c.width == CellWidth::Wide);
            (x, y, if wide { 2.0 } else { 1.0 })
        });
    let cursor_color = frame.cursor_color.unwrap_or(frame.foreground);
    let block_cursor = focused && frame.cursor.shape == CursorShape::Block;
    if let Some((x, y, w)) = cursor {
        let (left, top) = (x as f32 * cw, y as f32 * lh);
        p = p.fill_color(hsla(cursor_color));
        p = match (focused, frame.cursor.shape) {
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
                .font(&font_css(cell.style.bold, cell.style.italic))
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
    for (y, line) in frame.lines.iter().enumerate() {
        let top = y as f32 * lh;
        for (x, cell) in line.cells.iter().enumerate() {
            if cell.style.underline == 0 && !cell.style.strikethrough && cell.hyperlink.is_none() {
                continue;
            }
            let (fg, _) = cell_colors(frame, cell);
            p = p.global_alpha(1.0).fill_color(hsla(fg));
            if cell.style.underline != 0 || cell.hyperlink.is_some() {
                p = p.fill_rect(x as f32 * cw, top + lh - 3.0, cw, 1.0);
            }
            if cell.style.strikethrough {
                p = p.fill_rect(x as f32 * cw, top + mid, cw, 1.0);
            }
        }
    }
    p
}

/// 文字のないキーが送るもの（xtermと同じ）
fn key_bytes(key: &str, application_cursor: bool) -> Option<String> {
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

const BOUND_KEYS: &[&str] = &[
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

pub(super) fn pane(command: Option<SharedString>) -> impl IntoElement {
    let session: Rc<RefCell<Option<Session>>> = Rc::default();
    let rev = signal(0u64);
    let focused = signal(false);
    let error = signal(String::new());
    let sink = element_ref();
    let font = font_css(false, false);
    let cw = measure_text(&font, "0000000000").0 / 10.0;
    let metrics = text_metrics(&font, "│");
    let glyph_height = (metrics.ascent + metrics.descent).0;
    let lh = LINE_HEIGHT;

    // キー（文字のないもの）はフォーカス中だけ割り当てる
    {
        let session = session.clone();
        effect(move || {
            if !focused.get() {
                return;
            }
            let ctrl: Vec<String> = ('a'..='z').map(|c| format!("ctrl+{c}")).collect();
            for key in BOUND_KEYS.iter().map(|k| (*k).to_owned()).chain(ctrl) {
                let session = session.clone();
                let k = key.clone();
                on_key_with(
                    &key,
                    KeyOptions {
                        when: When::Always,
                        repeat: true,
                        for_focus: true,
                        ..Default::default()
                    },
                    move |_| {
                        if let Some(s) = session.borrow().as_ref()
                            && let Some(bytes) = key_bytes(&k, s.term.dec_mode(1))
                        {
                            s.send(&bytes);
                        }
                    },
                );
            }
        });
    }

    let on_layout = {
        let session = session.clone();
        move |bounds: &Bounds<Points>| {
            let cols = ((bounds.size.width.0 / cw).floor() as u16).max(1);
            let rows = ((bounds.size.height.0 / lh).floor() as u16).max(1);
            let mut guard = session.borrow_mut();
            if let Some(s) = guard.as_mut() {
                if s.term.size() != (cols, rows) {
                    let _ = s.term.resize(cols, rows, vt::CellSize::default());
                    if let Some(p) = &s.pty {
                        let _ = p.resize(PtySize { cols, rows });
                    }
                    rev.update(|r| *r += 1);
                }
                return;
            }
            // 実測のサイズが分かってから起動する
            let (term, queue) = match new_terminal(cols, rows) {
                Ok(t) => t,
                Err(e) => return error.set(e),
            };
            *guard = Some(Session {
                term,
                queue,
                pty: None,
            });
            drop(guard);
            let output = session.clone();
            match spawn_pty(command.clone(), PtySize { cols, rows }, move |chunk| {
                if let Some(s) = output.borrow_mut().as_mut() {
                    s.feed(chunk);
                }
                rev.update(|r| *r += 1);
            }) {
                Ok(p) => {
                    if let Some(s) = session.borrow_mut().as_mut() {
                        s.pty = Some(p);
                    }
                }
                Err(e) => error.set(e),
            }
            rev.update(|r| *r += 1);
        }
    };

    let painter = {
        let session = session.clone();
        move || {
            rev.get();
            let focused = focused.get();
            match session.borrow_mut().as_mut() {
                Some(s) => draw(s.term.frame(), cw, lh, focused, glyph_height),
                None => Painter::new(),
            }
        }
    };

    let on_wheel = {
        let session = session.clone();
        move |e: &WheelEvent| {
            let lines = match e.delta {
                WheelDelta::Lines(d) => (d.y * 3.0).round() as isize,
                WheelDelta::Points(d) => (d.y.0 / lh).round() as isize,
            };
            if lines == 0 {
                return;
            }
            if let Some(s) = session.borrow_mut().as_mut() {
                s.term.scroll(Scroll::Delta(lines));
            }
            rev.update(|r| *r += 1);
        }
    };

    // 文字の入力はIMEのため隠したテキスト欄で受ける。確定した分だけ送り、欄は空に戻す
    let on_change = {
        let session = session.clone();
        move |text: &str| {
            if text.is_empty() {
                return;
            }
            if let Some(s) = session.borrow().as_ref() {
                s.send(text);
            }
            sink.set_selection(0, text.encode_utf16().count() as u32);
            sink.insert_text("");
        }
    };

    view()
        .flex_1()
        .child(text(move || error.get()).text_xs())
        .child(
            view()
                .flex_1()
                .overflow_hidden()
                .on_layout(on_layout)
                .on_wheel(on_wheel)
                .on_press(move |_: &PressEvent| sink.focus())
                .child(canvas(painter).absolute().inset_0())
                .child(
                    input()
                        .element_ref(&sink)
                        .absolute()
                        .left(px(0.0))
                        .top(px(0.0))
                        .w(px(1.0))
                        .h(px(lh))
                        .opacity(0.02)
                        .caret(false)
                        .auto_correct(false)
                        .value(String::new())
                        .on_change(on_change)
                        .on_focus(move || focused.set(true))
                        .on_blur(move || focused.set(false)),
                ),
        )
}
