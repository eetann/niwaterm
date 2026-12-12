//! 方式A: nsh-baseの`Terminal`に、libghostty-vtのエミュレータを`TerminalEmulator`として差し込む。

use std::{cell::RefCell, collections::HashMap, rc::Rc};

use nsh_base::{
    Terminal, TerminalApi, TerminalColor, TerminalCursor, TerminalEmulator, TerminalEmulatorEvent,
    TerminalEmulatorFactory, TerminalEvent, TerminalLine, TerminalModes, TerminalRun, TerminalSize,
    TerminalStyle, terminal,
};
use nsh_core::prelude::*;

use super::{EventQueue, FONT_FAMILY, FONT_SIZE, LINE_HEIGHT, SCROLLBACK, new_terminal, spawn_pty};
use crate::pty::{Pty, PtySize};
use crate::vt::{self, CellWidth, Color, HistoryCell};

struct GhosttyEmulator {
    term: vt::Terminal,
    queue: EventQueue,
    /// 読んだ行。`feed`・`resize`で捨てる（行の読み出しは1セルずつ端末を引くため重い）
    cache: RefCell<HashMap<u64, TerminalLine>>,
}

fn color(c: Color) -> TerminalColor {
    match c {
        Color::Palette(n) => TerminalColor::Indexed(n),
        Color::Rgb(rgb) => TerminalColor::Rgb(rgb.r, rgb.g, rgb.b),
    }
}

fn style(cell: &HistoryCell) -> TerminalStyle {
    let mut s = TerminalStyle::default();
    s.fg = cell.fg.map(color);
    s.bg = cell.bg.map(color);
    s.bold = cell.style.bold;
    s.dim = cell.style.faint;
    s.italic = cell.style.italic;
    s.underline = cell.style.underline != 0;
    s.strikethrough = cell.style.strikethrough;
    s.inverse = cell.style.inverse;
    s.hidden = cell.style.invisible;
    s
}

fn to_line(cells: Vec<HistoryCell>) -> TerminalLine {
    let mut runs: Vec<TerminalRun> = Vec::new();
    for cell in &cells {
        // 全角の右半分は左半分の文字が2桁ぶん占める
        if cell.width == CellWidth::SpacerTail {
            continue;
        }
        let text = if cell.text.is_empty() {
            " "
        } else {
            &cell.text
        };
        let s = style(cell);
        match runs.last_mut() {
            Some(last) if last.style == s => last.text.push_str(text),
            _ => runs.push(TerminalRun::new(text, s)),
        }
    }
    // 末尾の既定のスタイルの空白は省く
    if let Some(last) = runs.last_mut()
        && last.style == TerminalStyle::default()
    {
        let trimmed = last.text.trim_end_matches(' ').len();
        last.text.truncate(trimmed);
        if last.text.is_empty() {
            runs.pop();
        }
    }
    TerminalLine::new(runs)
}

impl TerminalEmulator for GhosttyEmulator {
    fn feed(&mut self, bytes: &[u8]) {
        self.term.write(bytes);
        self.cache.borrow_mut().clear();
    }

    fn resize(&mut self, size: TerminalSize) {
        let _ = self
            .term
            .resize(size.cols, size.rows, vt::CellSize::default());
        self.cache.borrow_mut().clear();
    }

    fn line_count(&self) -> usize {
        self.term.history().total as usize
    }

    fn line(&self, index: usize) -> TerminalLine {
        let index = index as u64;
        if let Some(line) = self.cache.borrow().get(&index) {
            return line.clone();
        }
        let line = to_line(self.term.history_line(index));
        self.cache.borrow_mut().insert(index, line.clone());
        line
    }

    fn cursor(&self) -> Option<TerminalCursor> {
        // DECTCEM（?25）で隠されていれば出さない
        self.term.dec_mode(25).then(|| self.cursor_position())
    }

    fn cursor_position(&self) -> TerminalCursor {
        let (col, row) = self.term.cursor_position();
        let mut c = TerminalCursor::default();
        c.col = col;
        c.row = row;
        c
    }

    fn take_events(&mut self) -> Vec<TerminalEmulatorEvent> {
        super::take_events(&self.queue)
            .into_iter()
            .filter_map(|e| match e {
                vt::Event::WritePty(bytes) => Some(TerminalEmulatorEvent::Reply(bytes)),
                vt::Event::Bell => Some(TerminalEmulatorEvent::Bell),
                vt::Event::TitleChanged(t) => Some(TerminalEmulatorEvent::Title(t)),
                _ => None,
            })
            .collect()
    }

    fn modes(&self) -> TerminalModes {
        let mut m = TerminalModes::default();
        m.application_cursor = self.term.dec_mode(1);
        m.bracketed_paste = self.term.dec_mode(2004);
        m
    }
}

pub(super) fn pane(command: Option<SharedString>) -> impl IntoElement {
    provide_context(TerminalEmulatorFactory::new(|size, _scrollback| {
        let (term, queue) =
            new_terminal(size.cols, size.rows).expect("failed to create the terminal");
        Box::new(GhosttyEmulator {
            term,
            queue,
            cache: RefCell::default(),
        })
    }));
    let term_ref = component_ref::<Terminal>();
    let pty: Rc<RefCell<Option<Pty>>> = Rc::default();
    let error = signal(String::new());

    let on_data = {
        let pty = pty.clone();
        move |data: &SharedString| {
            if let Some(p) = pty.borrow().as_ref() {
                p.write(data.as_bytes());
            }
        }
    };

    let on_resize = {
        let pty = pty.clone();
        move |e: &TerminalEvent| {
            let TerminalEvent::Resize(cols, rows) = e else {
                return;
            };
            let size = PtySize {
                cols: *cols as u16,
                rows: *rows as u16,
            };
            if let Some(p) = pty.borrow().as_ref() {
                let _ = p.resize(size);
                return;
            }
            // 実測のサイズが分かってから起動する。起動直後のSIGWINCHを取りこぼすTUIが
            // 誤ったサイズのまま固着するため
            match spawn_pty(command.clone(), size, move |chunk| {
                if let Some(api) = term_ref.api::<TerminalApi>() {
                    api.write_bytes(chunk);
                }
            }) {
                Ok(p) => *pty.borrow_mut() = Some(p),
                Err(e) => error.set(e),
            }
        }
    };

    view()
        .flex_1()
        .child(text(move || error.get()).text_xs())
        .child(
            terminal()
                .component_ref(&term_ref)
                .font_family(FONT_FAMILY)
                .font_size(Points(FONT_SIZE))
                .line_height(Points(LINE_HEIGHT))
                .scrollback(SCROLLBACK as u32)
                .cursor_class("bg-foreground/60")
                .flex_1()
                .on_data(on_data)
                .on_resize(on_resize),
        )
}
