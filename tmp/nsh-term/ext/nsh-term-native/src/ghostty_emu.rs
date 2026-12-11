//! nsh-baseのTerminalEmulatorをlibghostty-vtで実装する。
//! 行はgrid_refでセルを1つずつ読む（libghostty-vt側は描画ループ向けではないと注意書きがあるため、
//! 読んだ行はfeedまでキャッシュする）。

use std::{
    cell::RefCell,
    collections::HashMap,
    rc::Rc,
};

use libghostty_vt::{
    Terminal, TerminalOptions,
    screen::CellWide,
    style::{StyleColor, Underline},
    terminal::{Mode, Point, PointCoordinate},
};
use nsh_base::{
    TerminalColor, TerminalCursor, TerminalEmulator, TerminalEmulatorEvent, TerminalLine,
    TerminalModes, TerminalRun, TerminalSize, TerminalStyle,
};

pub struct GhosttyEmulator {
    term: Terminal<'static, 'static>,
    events: Rc<RefCell<Vec<TerminalEmulatorEvent>>>,
    cache: RefCell<HashMap<usize, TerminalLine>>,
    count: std::cell::Cell<Option<usize>>,
    scrollback: usize,
}

impl GhosttyEmulator {
    pub fn new(size: TerminalSize, scrollback: usize) -> Self {
        let mut term = Terminal::new(TerminalOptions {
            cols: size.cols,
            rows: size.rows,
            // この版のlibghostty-vtはmax_scrollbackをバイト数として扱う（ドキュメント上は行数）
            max_scrollback: scrollback * size.cols as usize * 16,
        })
        .expect("ghostty terminal");
        let events: Rc<RefCell<Vec<TerminalEmulatorEvent>>> = Rc::default();
        {
            let ev = events.clone();
            term.on_pty_write(move |_t, data: &[u8]| {
                ev.borrow_mut().push(TerminalEmulatorEvent::Reply(data.to_vec()));
            })
            .expect("on_pty_write");
            let ev = events.clone();
            term.on_bell(move |_t| ev.borrow_mut().push(TerminalEmulatorEvent::Bell))
                .expect("on_bell");
            let ev = events.clone();
            term.on_title_changed(move |t| {
                let title = t.title().unwrap_or("").to_owned();
                ev.borrow_mut().push(TerminalEmulatorEvent::Title(title));
            })
            .expect("on_title_changed");
        }
        Self { term, events, cache: RefCell::default(), count: Default::default(), scrollback }
    }
}

fn color(c: StyleColor) -> Option<TerminalColor> {
    match c {
        StyleColor::None => None,
        StyleColor::Palette(p) => Some(TerminalColor::Indexed(p.0)),
        StyleColor::Rgb(rgb) => Some(TerminalColor::Rgb(rgb.r, rgb.g, rgb.b)),
    }
}

impl TerminalEmulator for GhosttyEmulator {
    fn feed(&mut self, bytes: &[u8]) {
        self.term.vt_write(bytes);
        self.cache.borrow_mut().clear();
        self.count.set(None);
    }

    fn resize(&mut self, size: TerminalSize) {
        let _ = self.term.resize(size.cols, size.rows, 8, 16);
        self.cache.borrow_mut().clear();
        self.count.set(None);
    }

    fn line_count(&self) -> usize {
        let actual = self.actual_count();
        let cap = self.scrollback + self.term.rows().unwrap_or(0) as usize;
        let n = actual.min(cap);
        DEBUG.with(|d| { let v = d.get(); d.set((n, v.1, self.term.cursor_y().unwrap_or(0))) });
        n
    }

    fn line(&self, index: usize) -> TerminalLine {
        // libghostty-vtはスクロールバックをページ単位で刈り込み行数がまとめて減るため、nsh側には直近cap行だけを見せて行数を一定に保つ
        let actual = self.actual_count();
        let n = self.line_count();
        self.actual_line(actual - n + index)
    }

    fn cursor(&self) -> Option<TerminalCursor> {
        self.cursor_impl()
    }

    fn cursor_position(&self) -> TerminalCursor {
        self.cursor_position_impl()
    }

    fn take_events(&mut self) -> Vec<TerminalEmulatorEvent> {
        std::mem::take(&mut *self.events.borrow_mut())
    }

    fn modes(&self) -> TerminalModes {
        self.modes_impl()
    }
}

impl GhosttyEmulator {
    fn actual_count(&self) -> usize {
        // total_rowsはPoint::Screenで数えた行数と一致しないことがあるため、grid_refが成功する最後の行を二分探索する
        let n = match self.count.get() {
            Some(n) => n,
            None => {
                let ok = |y: usize| self.term.grid_ref(Point::Screen(PointCoordinate { x: 0, y: y as u32 })).is_ok();
                let (mut lo, mut hi) = (0usize, self.term.total_rows().unwrap_or(0).max(1) * 2 + 64);
                if !ok(0) { 0 } else {
                    while hi - lo > 1 { let mid = (lo + hi) / 2; if ok(mid) { lo = mid } else { hi = mid } }
                    self.count.set(Some(lo + 1));
                    lo + 1
                }
            }
        };
        n
    }

    fn actual_line(&self, index: usize) -> TerminalLine {
        DEBUG.with(|d| { let v = d.get(); if index > v.1 || index + 200 < v.1 { d.set((v.0, index, v.2)) } });
        if let Some(l) = self.cache.borrow().get(&index) {
            return l.clone();
        }
        let cols = self.term.cols().unwrap_or(0);
        let mut runs: Vec<TerminalRun> = Vec::new();
        let mut buf = ['\0'; 16];
        for x in 0..cols {
            let Ok(gr) = self.term.grid_ref(Point::Screen(PointCoordinate { x, y: index as u32 })) else {
                break;
            };
            let Ok(cell) = gr.cell() else { continue };
            if matches!(cell.wide(), Ok(CellWide::SpacerTail) | Ok(CellWide::SpacerHead)) {
                continue;
            }
            let mut text = String::new();
            if cell.has_text().unwrap_or(false) {
                let n = gr.graphemes(&mut buf).unwrap_or(0);
                text.extend(&buf[..n]);
            }
            if text.is_empty() {
                text.push(' ');
            }
            let mut style = TerminalStyle::default();
            if cell.has_styling().unwrap_or(false) {
                if let Ok(s) = gr.style() {
                    style.fg = color(s.fg_color);
                    style.bg = color(s.bg_color);
                    style.bold = s.bold;
                    style.dim = s.faint;
                    style.italic = s.italic;
                    style.underline = !matches!(s.underline, Underline::None);
                    style.strikethrough = s.strikethrough;
                    style.inverse = s.inverse;
                    style.hidden = s.invisible;
                }
            }
            match runs.last_mut() {
                Some(r) if r.style == style => r.text.push_str(&text),
                _ => runs.push(TerminalRun::new(text, style)),
            }
        }
        let line = TerminalLine::new(runs);
        self.cache.borrow_mut().insert(index, line.clone());
        line
    }
}

impl GhosttyEmulator {
    fn cursor_impl(&self) -> Option<TerminalCursor> {
        if !self.term.is_cursor_visible().unwrap_or(true) {
            return None;
        }
        Some(self.cursor_position_impl())
    }

    fn cursor_position_impl(&self) -> TerminalCursor {
        let mut c = TerminalCursor::default();
        c.col = self.term.cursor_x().unwrap_or(0);
        c.row = self.term.cursor_y().unwrap_or(0);
        c
    }

    fn modes_impl(&self) -> TerminalModes {
        let mut m = TerminalModes::default();
        m.application_cursor = self.term.mode(Mode::DECCKM).unwrap_or(false);
        m.bracketed_paste = self.term.mode(Mode::BRACKETED_PASTE).unwrap_or(false);
        m
    }
}

thread_local! {
    pub static DEBUG: std::cell::Cell<(usize, usize, u16)> = const { std::cell::Cell::new((0, 0, 0)) };
}
