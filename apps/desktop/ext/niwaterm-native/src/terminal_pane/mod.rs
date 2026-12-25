//! ターミナル1枚の部品。端末セッション（`crate::session`）のビューポートの`Frame`を
//! Canvasへ自前で描く（`paint`）。nsh-baseの`Terminal`は行をテキストとして並べるため、ZWJ連結の
//! 絵文字・行の高さいっぱいの罫線とブロック要素・テーマの色・カーソルの形を満たせない。
//!
//! 文字の入力はIMEのため、カーソルの位置に置いた見えないテキスト欄で受ける。
//! 部品の大きさに入る桁数・行数は`onResize`で知らせ、セッションの大きさはアプリ側（Board）が合わせる。

mod font;
mod ime_window;
mod keys;
mod mouse;
mod paint;
mod scrollbar;
pub(crate) mod selection;

use std::{
    cell::{Cell, RefCell},
    rc::Rc,
};

use nsh_core::{element::input, keymap::When, prelude::*};

use crate::session::{Drag, Selected, Session};
use crate::vt::{self, Scroll};
use selection::Pos;
use selection::Unit;

/// 最後に`LinkHover`で知らせたセルと、その行の桁ごとの文字
struct LinkHover {
    cell: (u16, u16),
    cells: Vec<String>,
}

/// 端へ寄せている間のスクロール：1回に進む行数（上は負）と、選択を伸ばす先のポインタの位置
type AutoScroll = (f32, Point<Points>);

/// 選択のドラッグで端へ寄せている間に、スクロールを進める間隔
const AUTO_SCROLL_INTERVAL: std::time::Duration = std::time::Duration::from_millis(50);

/// 選択のドラッグ中のポインタの高さ`y`から、1回にスクロールする行数（上は負）を決める。
/// 上端・下端の半行ぶんの帯か、その外にあるときだけ動かし、外へ離れるほど速くする。
/// 帯を内側にも取るのは、要素の外へ出たマウスの移動が届かないこともあるため
fn auto_scroll_lines(y: f32, height: f32, line_height: f32) -> Option<f32> {
    if line_height <= 0.0 || height <= 0.0 {
        return None;
    }
    let edge = line_height / 2.0;
    if y < edge {
        Some(-(1.0 + ((edge - y) / line_height).floor()))
    } else if y > height - edge {
        Some(1.0 + ((y - (height - edge)) / line_height).floor())
    } else {
        None
    }
}

/// The props of [`TerminalPane`].
#[derive(Debug, Clone, PartialEq, Props)]
pub struct TerminalPaneProps {
    /// 描く端末セッションの番号（`TermSession.id()`）。起動前はnullで、大きさの知らせだけを出す。
    /// 部品を作ったときの値を使い続けるので、変えるときは部品ごと作り直す
    pub session: Prop<Option<f64>>,
    /// フォントの大きさ（ポイント）。省略時は13
    pub font_size: Prop<Option<f32>>,
    /// 行の高さ（ポイント）。省略時はフォントの大きさに合わせて決める（13のとき18）
    pub line_height: Prop<Option<f32>>,
    /// CSSのfont-familyの並び（`"HackGen Console NF", Menlo`）。省略時はOSの等幅フォント
    pub font_family: Prop<Option<String>>,
    /// 既定の地の色の不透明度（0〜1、appearance.backgroundOpacity）。省略時は1。
    /// 1未満にすると、透明にしたウィンドウの後ろが透ける。色を指定されたセルの地は不透明のまま
    pub background_opacity: Prop<Option<f32>>,
    /// trueのあいだ入力を受け取る（フォーカス中のタイル）。trueになったら入力欄へフォーカスを移す
    pub focus: Prop<bool>,
    /// trueのあいだ打った文字・キーを端末へ送らず、`HeldKey`で知らせる（prefixキーの後の2打目を待つ間）
    pub hold_input: Prop<bool>,
    /// trueのあいだIMEで変換中の文字を端末に重ねず`CompositionChange`で知らせ、候補ウィンドウを
    /// 部品の左下へ出す（コピーモードの検索欄のように、文字を端末の外へ打つ間）
    pub compose_outside: Prop<bool>,
    /// リンクを開くのに押しておく修飾キー（`cmd`・`ctrl`・`alt`・`shift`、link.modifier）。
    /// 省略時はmacOSが`cmd`、他が`ctrl`
    pub link_modifier: Prop<Option<String>>,
    /// 下線を引く平文のリンクの位置（`[行, 開始桁, 終了桁]`、終了桁は含まない）。
    /// `LinkHover`を受けたアプリが`link.rules`で見つけて返す
    pub link_highlight: Prop<Option<Vec<f64>>>,
}

/// The events of a [`TerminalPane`].
#[derive(Debug, Clone, PartialEq, Event)]
pub enum TerminalPaneEvent {
    /// 部品の大きさに入る桁数・行数と、セルの寸法（ピクセル単位の報告に使う）が変わった。
    /// アプリ側はこれでセッションを起動する・大きさを合わせる
    #[args(cols, rows, cellWidth, cellHeight)]
    Resize(f64, f64, f64, f64),
    /// 入力を受け取るようになった（クリック・フォーカスの移動）
    Focus,
    /// `holdInput`のあいだに文字・キーが打たれた（端末へは送っていない）。`text`は入力欄で確定した文字
    /// （IMEの確定など）で、文字を伴わないキーのときはnull。コピーモードの検索欄はこれで文字を受ける
    #[args(text)]
    HeldKey(Option<String>),
    /// `composeOutside`のあいだに、IMEで変換中の文字が変わった（確定・取り消しで空になる）
    #[args(text)]
    CompositionChange(String),
    /// マウスでの選択を終えた（ボタンを離した時点で選択が残っているときだけ）
    SelectionEnd,
    /// スクロールバックを遡っているか（最新の行から離れたか）が変わった
    #[args(scrolled)]
    ScrollChange(bool),
    /// リンクの修飾キーを押したまま、ポインタがセルの上に来た（または乗っている行の文字が変わった）。
    /// `cells`はその行の桁ごとの文字（全角文字の右半分は空文字列）。アプリは平文のリンクを探し、
    /// 見つかれば`linkHighlight`で返す
    #[args(cells, col, row)]
    LinkHover(Vec<String>, f64, f64),
    /// リンクの修飾キーを離した・ポインタが離れた。`linkHighlight`を消してよい
    LinkLeave,
    /// リンクの修飾キーを押しながらクリックした。`hyperlink`はそのセルのOSC 8のリンク先と、
    /// 同じリンクが続く範囲の文字（無ければnullと空文字列）。`cells`・`col`は平文のリンクを探すため。
    /// 開くかどうか（スキームの検証を含む）はアプリが決める
    #[args(hyperlink, hyperlinkText, cells, col)]
    LinkClick(Option<String>, String, Vec<String>, f64),
}

#[cfg(windows)]
const FONT_FAMILY: &str = "'Cascadia Mono'";
#[cfg(not(windows))]
const FONT_FAMILY: &str = "Menlo";
const FONT_SIZE: f32 = 13.0;
/// 行の高さを省略したときの、フォントの大きさに対する比
const LINE_HEIGHT_RATIO: f32 = 18.0 / 13.0;

/// フォントから測ったセルの寸法（ポイント）
#[derive(Debug, Clone, PartialEq)]
struct Dims {
    font_size: f32,
    font_family: Rc<str>,
    cw: f32,
    lh: f32,
    glyph_height: f32,
}

impl Dims {
    fn measure(font_size: Option<f32>, line_height: Option<f32>, family: Option<&str>) -> Self {
        let font_size = font_size.filter(|s| *s > 0.0).unwrap_or(FONT_SIZE);
        let family: Rc<str> = family
            .map(str::trim)
            .filter(|f| !f.is_empty())
            .map_or_else(
                || FONT_FAMILY.to_owned(),
                |f| font::canvas_family(f, FONT_FAMILY),
            )
            .into();
        let font = paint::font_css(font_size, false, false, &family);
        let metrics = text_metrics(&font, "│");
        Self {
            font_size,
            font_family: family,
            cw: measure_text(&font, "0000000000").0 / 10.0,
            lh: line_height
                .filter(|h| *h > 0.0)
                .unwrap_or((font_size * LINE_HEIGHT_RATIO).round()),
            glyph_height: (metrics.ascent + metrics.descent).0,
        }
    }

    /// 部品の大きさに入る桁数・行数と、報告に使うセルの寸法。右端はスクロールバーに空けておく
    fn grid(&self, (w, h): (f32, f32)) -> (u16, u16, vt::CellSize) {
        let cols = (((w - scrollbar::WIDTH) / self.cw).floor() as u16).max(1);
        let rows = ((h / self.lh).floor() as u16).max(1);
        // ピクセル単位の報告（SGR-Pixels・XTWINOPS）はポイントで答える
        let cell = vt::CellSize {
            width: self.cw.round() as u32,
            height: self.lh.round() as u32,
        };
        (cols, rows, cell)
    }
}
impl Session {
    /// ビューポート上のセル単位の位置（小数）を、画面内に収めた履歴座標にする
    fn history_pos(&self, (col, row): (f32, f32)) -> Pos {
        let (cols, rows) = self.core.term.size();
        let h = self.core.term.history();
        let x = (col.max(0.0) as u16).min(cols.saturating_sub(1));
        let y = (row.max(0.0) as u64).min(u64::from(rows).saturating_sub(1));
        (x, h.offset + y)
    }

    fn expand(&mut self, unit: Unit, at: Pos) -> (Pos, Pos) {
        let offset = self.core.term.history().offset;
        let cols = self.core.term.size().0;
        let frame = self.core.term.frame();
        let line =
            at.1.checked_sub(offset)
                .and_then(|y| frame.lines.get(y as usize));
        selection::expand(unit, at, line, cols)
    }

    fn anchors(&self, (start, end): (Pos, Pos)) -> Option<(vt::Anchor, vt::Anchor)> {
        Some((
            self.core.term.anchor(start.0, start.1)?,
            self.core.term.anchor(end.0, end.1)?,
        ))
    }

    /// 押した位置から選択を始める。1回のクリックではまだ何も選ばない
    fn start_selection(&mut self, at: (f32, f32), clicks: u32, rectangle: bool) {
        self.selection = None;
        let unit = if rectangle {
            Unit::Cell
        } else {
            Unit::from_clicks(clicks)
        };
        let pos = self.history_pos(at);
        let origin = self.expand(unit, pos);
        let Some(anchors) = self.anchors(origin) else {
            return;
        };
        self.drag = Some(Drag {
            unit,
            origin: anchors,
            rectangle,
        });
        if unit != Unit::Cell {
            self.set_selection(origin, false);
        }
    }

    fn extend_selection(&mut self, at: (f32, f32)) {
        let Some(drag) = &self.drag else {
            return;
        };
        let (unit, rectangle) = (drag.unit, drag.rectangle);
        let origin = (
            self.core.term.anchor_position(&drag.origin.0),
            self.core.term.anchor_position(&drag.origin.1),
        );
        let (Some(o0), Some(o1)) = origin else {
            self.drag = None;
            self.selection = None;
            return;
        };
        let pos = self.history_pos(at);
        let head = self.expand(unit, pos);
        // 押したセルの中で動いただけでは選び始めない。クリックで端末へフォーカスするときの
        // わずかな手ぶれで、押したセル1つだけの選択が残るため
        if unit == Unit::Cell && self.selection.is_none() && head == (o0, o1) {
            return;
        }
        self.set_selection(selection::span((o0, o1), head, rectangle), rectangle);
    }

    /// 選択のドラッグを終える。ドラッグ中で、選択が残っていたらtrue
    fn finish_drag(&mut self) -> bool {
        self.drag.take().is_some() && self.selection_span().is_some()
    }

    /// 履歴座標の範囲を（矩形でなく）選ぶ。コピーモードの選択に使う
    pub(crate) fn select(&mut self, start: Pos, end: Pos) {
        self.drag = None;
        self.set_selection((start, end), false);
    }

    /// コピーモードのカーソルのビューポート上の位置。画面の外ならNone
    fn copy_cursor_on_screen(&self) -> Option<(u16, u16)> {
        let (x, y) = self.copy_cursor?;
        let h = self.core.term.history();
        let row = y.checked_sub(h.offset)?;
        (row < h.len).then_some((x, row as u16))
    }

    fn set_selection(&mut self, span: (Pos, Pos), rectangle: bool) {
        self.selection = self.anchors(span).map(|(start, end)| Selected {
            start,
            end,
            rectangle,
            alternate: self.core.term.alternate_screen(),
        });
    }

    /// 選択範囲の今の位置（履歴座標）と、矩形か。端の行が消えていたら選択も消えたものとする
    fn selection_span(&self) -> Option<((Pos, Pos), bool)> {
        let s = self.selection.as_ref()?;
        if s.alternate != self.core.term.alternate_screen() {
            return None;
        }
        let start = self.core.term.anchor_position(&s.start)?;
        let end = self.core.term.anchor_position(&s.end)?;
        Some(((start, end), s.rectangle))
    }

    /// 選択範囲の両端（履歴座標）。矩形選択はコピーモードへ引き継げないのでNone
    pub(crate) fn selection_range(&self) -> Option<(Pos, Pos)> {
        let (span, rectangle) = self.selection_span()?;
        (!rectangle).then_some(span)
    }

    pub(crate) fn selected_text(&self) -> Option<String> {
        let ((start, end), rectangle) = self.selection_span()?;
        let options = vt::RangeOptions {
            rectangle,
            unwrap: true,
            trim: true,
        };
        self.core.term.text_range(start, end, options)
    }

    /// カーソルのビューポート上の位置（桁, 行）。スクロールして画面の外にあるときは負や画面の高さ以上になる
    fn caret(&self) -> (u16, i64) {
        let (x, y) = self.core.term.cursor_position();
        let h = self.core.term.history();
        let active_top = h.total.saturating_sub(u64::from(self.core.term.size().1));
        (x, active_top as i64 + i64::from(y) - h.offset as i64)
    }

    /// ビューポートの行ごとの、選ばれている桁の範囲
    fn selected_columns(&self) -> Vec<Option<(u16, u16)>> {
        let (cols, rows) = self.core.term.size();
        let Some((span, rectangle)) = self.selection_span() else {
            return Vec::new();
        };
        let offset = self.core.term.history().offset;
        (0..u64::from(rows))
            .map(|y| selection::columns_on_row(span, rectangle, offset + y, cols))
            .collect()
    }

    /// ビューポートの行ごとの、コピーモードの検索に一致した桁の範囲
    fn matched_columns(&self) -> Vec<Vec<(u16, u16)>> {
        if self.copy_matches.is_empty() {
            return Vec::new();
        }
        let (cols, rows) = self.core.term.size();
        let offset = self.core.term.history().offset;
        (0..u64::from(rows))
            .map(|y| {
                self.copy_matches
                    .iter()
                    .filter_map(|&span| selection::columns_on_row(span, false, offset + y, cols))
                    .collect()
            })
            .collect()
    }

    /// ビューポートに掛かるKitty graphicsの配置を読み、新しい画像はdata URIにして持っておく
    fn update_images(&mut self) -> Vec<vt::KittyPlacement> {
        let cache = &self.images;
        let (placements, new) = self.core.term.kitty_graphics(&|k| cache.contains_key(&k));
        for img in new {
            if let Some(uri) = image_uri(&img) {
                self.images.insert(img.key, uri);
            }
        }
        self.images
            .retain(|k, _| placements.iter().any(|p| p.image == *k));
        placements
    }

    /// ビューポート上のセルにあるOSC 8のリンク先と、同じリンク先が続く範囲の文字
    fn link_at(&mut self, (col, row): (u16, u16)) -> Option<(String, String)> {
        let frame = self.core.term.frame();
        let line = frame.lines.get(usize::from(row))?;
        let col = usize::from(col);
        let uri = line.cells.get(col)?.hyperlink.clone()?;
        let same = |c: &&vt::Cell| c.hyperlink.as_deref() == Some(uri.as_str());
        let start = col - line.cells[..col].iter().rev().take_while(same).count();
        let text = line.cells[start..]
            .iter()
            .take_while(same)
            .map(|c| line.cell_text(c))
            .collect();
        Some((uri, text))
    }

    /// ビューポートの行の、桁ごとの文字。平文のリンクをアプリ側で探すのに渡す
    fn line_cells(&mut self, row: u16) -> Vec<String> {
        let frame = self.core.term.frame();
        frame
            .lines
            .get(usize::from(row))
            .map(line_cells)
            .unwrap_or_default()
    }
}

/// 行の桁ごとの文字。空のセルは空白、全角文字の右半分と行末の空けたセルは空文字列にする
/// （アプリ側は文字列の位置を桁へ戻すのに、要素の位置をそのまま桁として使う）
fn line_cells(line: &vt::Line) -> Vec<String> {
    line.cells
        .iter()
        .map(|c| match c.width {
            vt::CellWidth::SpacerTail | vt::CellWidth::SpacerHead => String::new(),
            _ => match line.cell_text(c) {
                "" => " ".to_owned(),
                t => t.to_owned(),
            },
        })
        .collect()
}

/// `link.modifier`の修飾キーを押しているか。名前が無い・分からないときはOSの既定にする
fn link_modifier_held(m: &nsh_core::keymap::Modifiers, name: Option<&str>) -> bool {
    match name {
        Some("cmd") => m.cmd,
        Some("ctrl") => m.ctrl,
        Some("alt") => m.alt,
        Some("shift") => m.shift,
        _ if apple_keys() => m.cmd,
        _ => m.ctrl,
    }
}

/// `linkHighlight`の値を（行, 開始桁, 終了桁）にする。形が違えばNone
fn highlight_span(value: Option<&[f64]>) -> Option<(u16, u16, u16)> {
    let &[row, start, end] = value? else {
        return None;
    };
    let ok = |v: f64| v.is_finite() && v >= 0.0;
    (ok(row) && ok(start) && end > start).then_some((row as u16, start as u16, end as u16))
}

/// ターミナル1枚。
#[component]
pub fn TerminalPane(props: TerminalPaneProps, cx: Scope<TerminalPaneEvent>) -> impl IntoElement {
    let session: Rc<RefCell<Option<Session>>> = props
        .session
        .get_untracked()
        .and_then(|id| crate::session::get(id as u64))
        .unwrap_or_default();
    let rev = signal(0u64);
    let hold = props.hold_input;
    let compose_outside = props.compose_outside;
    let link_modifier = props.link_modifier;
    let link_highlight = props.link_highlight;
    // リンクの修飾キーを押したままポインタが乗っているセル（ポインタの形に使う）と、
    // 最後に`LinkHover`で知らせたセル・行の文字（同じものを何度も知らせない）
    let hover_cell = signal(None::<(u16, u16)>);
    let link_hover: Rc<RefCell<Option<LinkHover>>> = Rc::default();
    // 呼び出し元（ポインタの移動・描画）はセッションを借りたままなので、知らせるのは次のフレームに回す。
    // その場で知らせると、受けたアプリが`linkHighlight`を変えて描き直しが走り、セッションを借り直して落ちる
    let update_link_hover = {
        let link_hover = link_hover.clone();
        move |s: &mut Session, at: Option<(u16, u16)>| {
            let Some(cell) = at else {
                if link_hover.borrow_mut().take().is_some() {
                    drop(request_animation_frame(move |_| {
                        hover_cell.set(None);
                        cx.emit(TerminalPaneEvent::LinkLeave);
                    }));
                }
                return;
            };
            let cells = s.line_cells(cell.1);
            let mut last = link_hover.borrow_mut();
            let unchanged = last
                .as_ref()
                .is_some_and(|l| l.cell == cell && l.cells == cells);
            if unchanged {
                return;
            }
            *last = Some(LinkHover {
                cell,
                cells: cells.clone(),
            });
            drop(last);
            drop(request_animation_frame(move |_| {
                hover_cell.set(Some(cell));
                cx.emit(TerminalPaneEvent::LinkHover(
                    cells,
                    f64::from(cell.0),
                    f64::from(cell.1),
                ));
            }));
        }
    };
    let focused = signal(false);
    // 端末の部品のルートビュー上の位置（ポイント）。部品の上でのポインタの位置とルートビュー上の位置の差から、
    // 押したとき・ポインタが動いたときに分かる（部品の位置を問い合わせる手段が無いため）
    let page_origin = signal(None::<(f32, f32)>);
    let note_origin = move |position: Point<Points>, page: Point<Points>| {
        let origin = Some((page.x.0 - position.x.0, page.y.0 - position.y.0));
        if page_origin.get_untracked() != origin {
            page_origin.set(origin);
        }
    };
    // IMEで変換中の文字。確定するまで端末へは送らず、カーソルの位置に重ねて描く
    let composing = signal(String::new());
    // 部品の大きさ（ポイント）。スクロールバーの位置に使う
    let view_size: Rc<Cell<(f32, f32)>> = Rc::default();
    // スクロールバーのつまみを掴んだ位置（つまみの上端からの距離）
    let bar_grab: Rc<Cell<Option<f32>>> = Rc::default();
    let sink = element_ref();
    let dims = signal(Dims::measure(
        props.font_size.get_untracked(),
        props.line_height.get_untracked(),
        props.font_family.get_untracked().as_deref(),
    ));
    // 最後に知らせた桁数・行数・セルの寸法。同じ大きさを何度も知らせない
    let reported: Rc<Cell<Option<(u16, u16, vt::CellSize)>>> = Rc::default();
    let report_size = {
        let reported = reported.clone();
        move |grid: (u16, u16, vt::CellSize)| {
            if reported.get() == Some(grid) {
                return;
            }
            reported.set(Some(grid));
            let (cols, rows, cell) = grid;
            cx.emit(TerminalPaneEvent::Resize(
                f64::from(cols),
                f64::from(rows),
                f64::from(cell.width),
                f64::from(cell.height),
            ));
        }
    };
    {
        let want = props.focus;
        // 描かれる前の要素へのfocusは捨てられる。分割で増えたタイル・開いたポップアップのように
        // focusがtrueのまま作られた部品は、描かれるまでフレームごとに待ってからフォーカスを取る
        fn focus_when_drawn(sink: ElementRef, want: Prop<bool>, frames_left: u32) {
            if !want.get_untracked() {
                return;
            }
            if sink.node().is_some() {
                sink.focus();
                // nshの中で既にフォーカスを持っている入力欄にはon_focusが来ないので、ここでも取り返す
                ime_window::reclaim_focus_from_child();
            } else if frames_left > 0 {
                drop(request_animation_frame(move |_| {
                    focus_when_drawn(sink, want, frames_left - 1);
                }));
            }
        }
        effect(move || {
            if want.get() {
                focus_when_drawn(sink, want, 10);
            }
        });
    }
    // セッションの中身が変わったら（出力・大きさの変更・閉じた）描き直す
    if let Some(mut changes) = session.borrow().as_ref().map(Session::subscribe) {
        spawn(async move {
            while changes.changed().await.is_ok() {
                rev.update(|r| *r += 1);
            }
            rev.update(|r| *r += 1);
        });
    }
    // フォントの大きさ・行の高さが変わったら測り直し、桁数・行数を知らせ直す
    {
        let view_size = view_size.clone();
        let report_size = report_size.clone();
        let (font_size, line_height, font_family) =
            (props.font_size, props.line_height, props.font_family);
        effect(move || {
            let d = Dims::measure(
                font_size.get(),
                line_height.get(),
                font_family.get().as_deref(),
            );
            if d == dims.get_untracked() {
                return;
            }
            report_size(d.grid(view_size.get()));
            dims.set(d);
            rev.update(|r| *r += 1);
        });
    }

    // キー（文字のないもの）はフォーカス中だけ割り当てる
    {
        let session = session.clone();
        effect(move || {
            if !focused.get() {
                return;
            }
            // macOSのCmd+Cは選択範囲のコピー（他のOSのCtrl+Shift+C・Ctrl+Shift+Vは設定のキーバインドが持つ）。
            // Cmd+Vは隠したテキスト欄の貼り付け（on_paste）として届く
            if apple_keys() {
                let session = session.clone();
                on_key_with(
                    "cmd+c",
                    KeyOptions {
                        when: When::Always,
                        for_focus: true,
                        ..Default::default()
                    },
                    move |_| {
                        if let Some(text) =
                            session.borrow().as_ref().and_then(Session::selected_text)
                        {
                            drop(set_clipboard_text(text));
                        }
                    },
                );
            }
            for (key, bytes) in keys::bindings(apple_keys()) {
                let session = session.clone();
                on_key_with(
                    &key,
                    KeyOptions {
                        when: When::Always,
                        repeat: true,
                        for_focus: true,
                        ..Default::default()
                    },
                    move |_| {
                        if hold.get_untracked() {
                            cx.emit(TerminalPaneEvent::HeldKey(None));
                            return;
                        }
                        let scrolled = session.borrow_mut().as_mut().is_some_and(|s| {
                            let data = bytes.encode(s.core.term.dec_mode(1));
                            s.core.type_in(data.as_bytes())
                        });
                        if scrolled {
                            rev.update(|r| *r += 1);
                        }
                    },
                );
            }
        });
    }

    let on_layout = {
        let view_size = view_size.clone();
        move |bounds: &Bounds<Points>| {
            let size = (bounds.size.width.0, bounds.size.height.0);
            view_size.set(size);
            report_size(dims.get_untracked().grid(size));
            rev.update(|r| *r += 1);
        }
    };

    // 遡り始める経路（ホイール・スクロールバー・選択の端寄せ・アプリ側の操作）と戻る経路（打鍵・出力）が
    // ばらばらなので、どれを通っても必ず描き直す描画の中で見て、変わったときだけ知らせる
    let last_scrolled: Rc<Cell<Option<bool>>> = Rc::default();
    let painter = {
        let session = session.clone();
        let view_size = view_size.clone();
        let background_opacity = props.background_opacity;
        let link_hover = link_hover.clone();
        let update_link_hover = update_link_hover.clone();
        move || {
            rev.get();
            let background_alpha = background_opacity.get().unwrap_or(1.0).clamp(0.0, 1.0);
            let focused = focused.get();
            match session.borrow_mut().as_mut() {
                Some(s) => {
                    let scrolled = !s.core.term.viewport_pinned();
                    if last_scrolled.replace(Some(scrolled)) != Some(scrolled) {
                        cx.emit(TerminalPaneEvent::ScrollChange(scrolled));
                    }
                    // ポインタの下の行が出力で書き換わったら、平文のリンクを探し直してもらう
                    let hovered = link_hover.borrow().as_ref().map(|l| l.cell);
                    if hovered.is_some() {
                        update_link_hover(s, hovered);
                    }
                    let link = highlight_span(link_highlight.get().as_deref())
                        .filter(|_| hover_cell.get().is_some());
                    let selected = s.selected_columns();
                    let composition = if compose_outside.get() {
                        String::new()
                    } else {
                        composing.get()
                    };
                    let (w, h) = view_size.get();
                    let d = dims.get();
                    let metrics = paint::Metrics {
                        cw: d.cw,
                        lh: d.lh,
                        glyph_height: d.glyph_height,
                        font_size: d.font_size,
                        font_family: &d.font_family,
                        background_alpha,
                        width: w,
                        height: h,
                        selection: s.highlight.selection,
                        search_hit: s.highlight.search_hit,
                    };
                    let placements = s.update_images();
                    let images: Vec<paint::ImageDraw> = placements
                        .iter()
                        .filter_map(|placement| {
                            Some(paint::ImageDraw {
                                uri: s.images.get(&placement.image)?,
                                placement,
                            })
                        })
                        .collect();
                    let copy_cursor = s.copy_cursor_on_screen();
                    let matched = s.matched_columns();
                    let marks = paint::Marks {
                        selected: &selected,
                        matched: &matched,
                        copy_cursor,
                        link,
                    };
                    let p = paint::draw(
                        s.core.term.frame(),
                        &marks,
                        &composition,
                        &images,
                        focused,
                        &metrics,
                    );
                    match scrollbar::thumb(s.core.term.history(), h) {
                        Some((top, height)) => {
                            let fg = s.core.term.frame().foreground;
                            paint::scrollbar(
                                p,
                                fg,
                                w - scrollbar::WIDTH,
                                top,
                                scrollbar::WIDTH,
                                height,
                            )
                        }
                        None => p,
                    }
                }
                None => Painter::new(),
            }
        }
    };

    // アプリがマウスを掴んでいる間（トラッキング中）のクリック・ドラッグ・ホイールはアプリへ送る。
    // Shiftを押している間は掴まれていても送らず、選択・スクロールに使う
    let cell_at = move |p: Point<Points>| {
        let d = dims.get_untracked();
        (p.x.0 / d.cw, p.y.0 / d.lh)
    };
    let grid_cell = move |p: Point<Points>| {
        let (col, row) = cell_at(p);
        (col.max(0.0) as u16, row.max(0.0) as u16)
    };
    let dragging: Rc<Cell<Option<vt::MouseButton>>> = Rc::default();
    let report = move |s: &mut Session,
                       action: vt::MouseAction,
                       button: Option<vt::MouseButton>,
                       mods: vt::Mods,
                       at: Point<Points>,
                       pressed: bool| {
        let (col, row) = cell_at(at);
        let bytes = s.core.term.encode_mouse(&vt::MouseInput {
            action,
            button,
            mods,
            col,
            row,
            any_button_pressed: pressed,
        });
        s.core.send_bytes(&bytes);
    };

    let on_press_down = {
        let session = session.clone();
        let dragging = dragging.clone();
        let view_size = view_size.clone();
        let bar_grab = bar_grab.clone();
        move |e: &PressEvent| {
            note_origin(e.position, e.page_position);
            sink.focus();
            let mut guard = session.borrow_mut();
            let Some(s) = guard.as_mut() else {
                return;
            };
            // リンクの修飾キーを押しながらのクリックは、アプリへ知らせて開いてもらう。
            // OSC 8のリンクか下線を引いた平文のリンクの上なら、マウスレポート・選択には使わない。
            // 平文のリンクはアプリ側でしか見つけられないので、下線がまだ無い（修飾キーを押してから
            // ポインタを動かしていない）ときは知らせたうえで通常の押下としても扱う
            if link_modifier_held(&e.modifiers, link_modifier.get_untracked().as_deref()) {
                let cell = grid_cell(e.position);
                let osc8 = s.link_at(cell);
                let highlighted = highlight_span(link_highlight.get_untracked().as_deref())
                    .is_some_and(|(row, start, end)| {
                        row == cell.1 && (start..end).contains(&cell.0)
                    });
                let on_link = osc8.is_some() || highlighted;
                let cells = s.line_cells(cell.1);
                drop(guard);
                let (uri, text) = osc8.unzip();
                cx.emit(TerminalPaneEvent::LinkClick(
                    uri,
                    text.unwrap_or_default(),
                    cells,
                    f64::from(cell.0),
                ));
                if on_link {
                    return;
                }
                guard = session.borrow_mut();
            }
            let Some(s) = guard.as_mut() else {
                return;
            };
            // スクロールバー。つまみの外を押したら、つまみの中央をそこへ動かしてから掴む
            let (w, h) = view_size.get();
            if e.position.x.0 >= w - scrollbar::WIDTH
                && let Some((top, height)) = scrollbar::thumb(s.core.term.history(), h)
            {
                let y = e.position.y.0;
                let grab = if (top..top + height).contains(&y) {
                    y - top
                } else {
                    height / 2.0
                };
                bar_grab.set(Some(grab));
                let row = scrollbar::row_at(s.core.term.history(), h, y - grab);
                s.core.term.scroll(Scroll::Row(row));
                drop(guard);
                rev.update(|r| *r += 1);
                return;
            }
            if !e.modifiers.shift && s.core.term.mouse_tracking() {
                let left = vt::MouseButton::Left;
                dragging.set(Some(left));
                let mods = mouse::mods(&e.modifiers);
                report(
                    s,
                    vt::MouseAction::Press,
                    Some(left),
                    mods,
                    e.position,
                    true,
                );
                return;
            }
            // Altを押しながらのドラッグは矩形で選ぶ
            s.start_selection(cell_at(e.position), e.clicks, e.modifiers.alt);
            drop(guard);
            rev.update(|r| *r += 1);
        }
    };

    // 選択のドラッグ中に上端・下端へ寄せている間は、一定の間隔でスクロールして選択を伸ばし続ける。
    // マウスを止めていても進むよう、移動のたびではなくタイマーで動かす
    let auto_scroll: Rc<Cell<Option<AutoScroll>>> = Rc::default();
    let auto_scroll_task: Rc<RefCell<Option<Spawned<()>>>> = Rc::default();
    let update_auto_scroll = {
        let session = session.clone();
        let auto_scroll = auto_scroll.clone();
        let auto_scroll_task = auto_scroll_task.clone();
        move |next: Option<AutoScroll>| {
            auto_scroll.set(next);
            if next.is_none() {
                auto_scroll_task.borrow_mut().take();
                return;
            }
            if auto_scroll_task.borrow().is_some() {
                return;
            }
            let session = session.clone();
            let auto_scroll = auto_scroll.clone();
            let task = set_interval(AUTO_SCROLL_INTERVAL, move || {
                let Some((lines, at)) = auto_scroll.get() else {
                    return;
                };
                let mut guard = session.borrow_mut();
                let Some(s) = guard.as_mut() else {
                    return;
                };
                if s.drag.is_none() {
                    auto_scroll.set(None);
                    return;
                }
                s.core.term.scroll(Scroll::Delta(lines as isize));
                s.extend_selection(cell_at(at));
                drop(guard);
                rev.update(|r| *r += 1);
            });
            *auto_scroll_task.borrow_mut() = Some(task);
        }
    };

    let on_mouse_move = {
        let session = session.clone();
        let update_link_hover = update_link_hover.clone();
        let dragging = dragging.clone();
        let bar_grab = bar_grab.clone();
        let view_size = view_size.clone();
        let update_auto_scroll = update_auto_scroll.clone();
        move |e: &MouseEvent| {
            note_origin(e.position, e.page_position);
            let mut guard = session.borrow_mut();
            let Some(s) = guard.as_mut() else {
                return;
            };
            if let Some(grab) = bar_grab.get() {
                if e.pressed_button == Some(MouseButton::Left) {
                    let (_, h) = view_size.get();
                    let row = scrollbar::row_at(s.core.term.history(), h, e.position.y.0 - grab);
                    s.core.term.scroll(Scroll::Row(row));
                    drop(guard);
                    rev.update(|r| *r += 1);
                    return;
                }
                bar_grab.set(None);
            }
            let link_held =
                link_modifier_held(&e.modifiers, link_modifier.get_untracked().as_deref());
            let hover = (link_held && e.pressed_button.is_none()).then(|| grid_cell(e.position));
            update_link_hover(s, hover);
            let mods = mouse::mods(&e.modifiers);
            let motion = vt::MouseAction::Motion;
            let left_held = e.pressed_button == Some(MouseButton::Left);
            // 要素の外で離したボタンは`on_mouse_up`に届かないため、ボタンの無い移動で終わりとみなす
            if !left_held {
                if s.drag.is_some() {
                    update_auto_scroll(None);
                }
                if s.finish_drag() {
                    cx.emit(TerminalPaneEvent::SelectionEnd);
                }
                if let Some(b) = dragging.take() {
                    report(
                        s,
                        vt::MouseAction::Release,
                        Some(b),
                        mods,
                        e.position,
                        false,
                    );
                }
            }
            if let Some(b) = dragging.get() {
                report(s, motion, Some(b), mods, e.position, true);
            } else if s.drag.is_some() {
                s.extend_selection(cell_at(e.position));
                drop(guard);
                let (_, h) = view_size.get();
                let lh = dims.get_untracked().lh;
                update_auto_scroll(
                    auto_scroll_lines(e.position.y.0, h, lh).map(|lines| (lines, e.position)),
                );
                rev.update(|r| *r += 1);
            } else if !e.modifiers.shift && s.core.term.dec_mode(1003) {
                // ボタンを押していない間の移動を求めるのはDEC 1003だけ
                report(s, motion, None, mods, e.position, false);
            }
        }
    };

    // 要素の外で離したボタンは`on_mouse_up`にも`on_mouse_move`にも届かない。ドラッグの終わりは
    // 外で離しても届くので、端へ寄せたスクロールを止め、選択のドラッグを終える
    let on_pan_end = {
        let session = session.clone();
        let stop_auto_scroll = update_auto_scroll.clone();
        move |_: &PanEvent| {
            stop_auto_scroll(None);
            let finished = session
                .borrow_mut()
                .as_mut()
                .is_some_and(|s| s.finish_drag());
            if finished {
                cx.emit(TerminalPaneEvent::SelectionEnd);
            }
        }
    };

    // nshの押下（on_press_up）はポインタが少し動くと終わってしまうため、ドラッグの終わりはここで見る
    let on_mouse_up = {
        let session = session.clone();
        let stop_auto_scroll = update_auto_scroll.clone();
        move |e: &MouseEvent| {
            let mut guard = session.borrow_mut();
            let Some(s) = guard.as_mut() else {
                return;
            };
            let Some(button) = e.button.and_then(mouse::button) else {
                return;
            };
            let mods = mouse::mods(&e.modifiers);
            if button == vt::MouseButton::Left {
                bar_grab.set(None);
                if s.finish_drag() {
                    cx.emit(TerminalPaneEvent::SelectionEnd);
                }
                stop_auto_scroll(None);
                if let Some(b) = dragging.take() {
                    report(
                        s,
                        vt::MouseAction::Release,
                        Some(b),
                        mods,
                        e.position,
                        false,
                    );
                }
                return;
            }
            if e.modifiers.shift || !s.core.term.mouse_tracking() {
                return;
            }
            // nshは左以外のボタンの押下を知らせないため、離したときに押下と解放をまとめて送る
            let mods = mouse::mods(&e.modifiers);
            report(
                s,
                vt::MouseAction::Press,
                Some(button),
                mods,
                e.position,
                true,
            );
            report(
                s,
                vt::MouseAction::Release,
                Some(button),
                mods,
                e.position,
                false,
            );
        }
    };

    let on_wheel = {
        let session = session.clone();
        let carry = Cell::new(0.0f32);
        move |e: &WheelEvent| {
            let mut c = carry.get();
            let lines = mouse::wheel_lines(&e.delta, dims.get_untracked().lh, &mut c);
            carry.set(c);
            if lines == 0 {
                return;
            }
            let mut guard = session.borrow_mut();
            let Some(s) = guard.as_mut() else {
                return;
            };
            let count = lines.unsigned_abs().min(mouse::MAX_WHEEL_REPORTS as u32);
            if !e.modifiers.shift && s.core.term.mouse_tracking() {
                let button = if lines < 0 {
                    vt::MouseButton::WheelUp
                } else {
                    vt::MouseButton::WheelDown
                };
                let mods = mouse::mods(&e.modifiers);
                for _ in 0..count {
                    report(
                        s,
                        vt::MouseAction::Press,
                        Some(button),
                        mods,
                        e.position,
                        false,
                    );
                }
                return;
            }
            // 代替スクリーン（less・vimなど）にはスクロールバックが無いため、
            // ホイールを矢印キーとして送る（DEC 1007、既定で有効）
            if s.core.term.alternate_screen() && s.core.term.dec_mode(1007) {
                let arrow = keys::KeyBytes::Cursor(if lines < 0 { 'A' } else { 'B' });
                s.core
                    .send(&arrow.encode(s.core.term.dec_mode(1)).repeat(count as usize));
                return;
            }
            s.core.term.scroll(Scroll::Delta(lines as isize));
            drop(guard);
            rev.update(|r| *r += 1);
        }
    };

    // 文字の入力はIMEのため隠したテキスト欄で受ける。確定した分だけ送り、欄は空に戻す
    // 再描画（rev）のたびにカーソルの位置（ポイント）を読み直す
    let caret = {
        let session = session.clone();
        let view_size = view_size.clone();
        move || {
            rev.get();
            // 端末の外の検索欄へ打つ間は、候補ウィンドウがその欄の近く（左下）に出るよう最下行へ置く
            if compose_outside.get() {
                let d = dims.get();
                return (0.0, (view_size.get().1 - d.lh).max(0.0));
            }
            let Ok(guard) = session.try_borrow() else {
                return (0.0, 0.0);
            };
            guard.as_ref().map_or((0.0, 0.0), |s| {
                let (x, y) = s.caret();
                let d = dims.get();
                (f32::from(x) * d.cw, y as f32 * d.lh)
            })
        }
    };
    let caret = Rc::new(caret);
    let caret_y = caret.clone();
    // フォーカス中は、IMEの候補を出す位置（ルートビュー上のカーソル）を知らせる（ime_window::set_caret）
    {
        let caret = caret.clone();
        let owner = ime_window::new_caret_owner();
        effect(move || {
            let is_focused = focused.get();
            let origin = page_origin.get();
            let (x, y) = caret();
            let spot = origin
                .filter(|_| is_focused)
                .map(|(ox, oy)| [ox + x, oy + y, dims.get().lh]);
            ime_window::set_caret(owner, spot);
        });
    }

    // 欄に残っている文字のうち、既に送った分。IMEが確定と同時に次の変換を始めると（確定せずに
    // 次の文字を打ったとき）、変換中の欄へは`insert_text`が効かず送った分が欄に残る。
    // 次の確定では欄の中身が丸ごと届くので、送った分を差し引かないと同じ文字を二重に送る
    let sent: Rc<RefCell<String>> = Rc::default();
    let on_change = {
        let session = session.clone();
        move |text: &str| {
            let fresh = {
                let mut sent = sent.borrow_mut();
                let fresh = unsent(text, &sent).to_owned();
                text.clone_into(&mut sent);
                fresh
            };
            if text.is_empty() {
                return;
            }
            // 空にするのは変換中でないときにしか効かない。効かなければ次の`on_change`でまた試す
            sink.set_selection(0, text.encode_utf16().count() as u32);
            sink.insert_text("");
            if fresh.is_empty() {
                return;
            }
            if hold.get_untracked() {
                cx.emit(TerminalPaneEvent::HeldKey(Some(fresh)));
                return;
            }
            let scrolled = session
                .borrow_mut()
                .as_mut()
                .is_some_and(|s| s.core.type_in(fresh.as_bytes()));
            if scrolled {
                rev.update(|r| *r += 1);
            }
        }
    };

    // 貼り付けは欄へ入れず、ブラケットペーストの有無に合わせて直接PTYへ送る
    let on_paste = {
        let session = session.clone();
        move |e: &PasteEvent| {
            if e.text.is_empty() {
                return;
            }
            let scrolled = session.borrow_mut().as_mut().is_some_and(|s| {
                let bytes = s.core.term.encode_paste(&e.text);
                s.core.type_in(&bytes)
            });
            if scrolled {
                rev.update(|r| *r += 1);
            }
        }
    };

    view().flex_1().child(
        view()
            .flex_1()
            .overflow_hidden()
            .on_layout(on_layout)
            .cursor({
                let session = session.clone();
                move || {
                    rev.get();
                    let Ok(mut guard) = session.try_borrow_mut() else {
                        return mouse::cursor(8);
                    };
                    let Some(s) = guard.as_mut() else {
                        return mouse::cursor(8);
                    };
                    // リンクの修飾キーを押したままリンクの上にいる間は、開けることを指の形で示す
                    if let Some(cell) = hover_cell.get() {
                        let highlighted = highlight_span(link_highlight.get().as_deref())
                            .is_some_and(|(row, start, end)| {
                                row == cell.1 && (start..end).contains(&cell.0)
                            });
                        if highlighted || s.link_at(cell).is_some() {
                            return Cursor::Pointer;
                        }
                    }
                    mouse::cursor(s.core.term.mouse_shape())
                }
            })
            .on_wheel(on_wheel)
            .on_press_down(on_press_down)
            .on_mouse_move(on_mouse_move)
            .on_mouse_up(on_mouse_up)
            .on_pan_end(on_pan_end)
            .child(canvas(painter).absolute().inset_0())
            .child(
                input()
                    .element_ref(&sink)
                    .absolute()
                    .left(px(0.0))
                    .top(px(0.0))
                    // IMEの候補ウィンドウが変換中の文字の下に出るよう、カーソルの位置へ動かす
                    .translate_x(move || DefiniteLength::from(px(caret().0)))
                    .translate_y(move || DefiniteLength::from(px(caret_y().1)))
                    .w(px(1.0))
                    .h(px(dims.get_untracked().lh))
                    .opacity(0.02)
                    .caret(false)
                    .auto_correct(false)
                    .value(String::new())
                    .on_change(on_change)
                    .on_composition_change(move |c: &Composition| {
                        composing.set(c.text.clone());
                        if compose_outside.get_untracked() {
                            cx.emit(TerminalPaneEvent::CompositionChange(c.text.clone()));
                        }
                    })
                    .paste_behavior(PasteBehavior::Report)
                    .on_paste(on_paste)
                    .on_focus(move || {
                        ime_window::reclaim_focus_from_child();
                        focused.set(true);
                        cx.emit(TerminalPaneEvent::Focus);
                    })
                    .on_blur({
                        let session = session.clone();
                        move || {
                            focused.set(false);
                            // 後ろへ回ったウィンドウには修飾キーを離したことが届かないため、下線を消しておく
                            // 押下などの処理中（セッションを借りている間）に届いたフォーカスの移動では触らない
                            if let Ok(mut guard) = session.try_borrow_mut()
                                && let Some(s) = guard.as_mut()
                            {
                                update_link_hover(s, None);
                            }
                        }
                    }),
            ),
    )
}

/// 入力欄の中身`text`のうち、まだ端末へ送っていない分。欄は末尾へ足されるか空にされるかなので、
/// 送った分`sent`で始まっていればその続きだけ、始まっていなければ（空にした後に打たれた）全部
fn unsent<'a>(text: &'a str, sent: &str) -> &'a str {
    text.strip_prefix(sent).unwrap_or(text)
}

/// 画像をキャンバスで描けるPNGのdata URIにする
fn image_uri(img: &vt::KittyImage) -> Option<String> {
    use base64::Engine;
    let mut bytes = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut bytes, img.width, img.height);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut w = enc.write_header().ok()?;
        w.write_image_data(&img.rgba).ok()?;
    }
    let data = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:image/png;base64,{data}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn highlight_needs_a_row_and_a_non_empty_span() {
        assert_eq!(highlight_span(Some(&[2.0, 3.0, 8.0])), Some((2, 3, 8)));
        assert_eq!(highlight_span(Some(&[2.0, 3.0, 3.0])), None);
        assert_eq!(highlight_span(Some(&[-1.0, 0.0, 4.0])), None);
        assert_eq!(highlight_span(Some(&[1.0, 2.0])), None);
        assert_eq!(highlight_span(None), None);
    }

    #[test]
    fn unsent_skips_what_stayed_in_the_field_after_being_sent() {
        // 変換中で欄を空にできず、送った「変換」が残ったまま次の確定が届く
        assert_eq!(unsent("変換次", "変換"), "次");
        assert_eq!(unsent("変換", "変換"), "");
        assert_eq!(unsent("あ", ""), "あ");
        // 欄を空にした後に打たれた
        assert_eq!(unsent("x", "変換"), "x");
    }

    #[test]
    fn auto_scroll_only_near_the_edges_and_faster_further_out() {
        let (h, lh) = (200.0, 20.0);
        assert_eq!(auto_scroll_lines(100.0, h, lh), None);
        assert_eq!(auto_scroll_lines(5.0, h, lh), Some(-1.0));
        assert_eq!(auto_scroll_lines(-35.0, h, lh), Some(-3.0));
        assert_eq!(auto_scroll_lines(195.0, h, lh), Some(1.0));
        assert_eq!(auto_scroll_lines(240.0, h, lh), Some(3.0));
        assert_eq!(auto_scroll_lines(5.0, 0.0, lh), None);
    }
}
