//! 部品が描く端末の状態と、番号で引く表。端末の芯（[`niwaterm_term::Session`]）に、選択・
//! コピーモードのような描画側の状態を足す。
//!
//! アプリは[`register`]した番号を`TerminalPane`の`session`へ渡し、中身は[`get`]で引いて操作する。
//! どちらもエンジンのスレッドで動くので、表はスレッドローカルに置く。中身を変えたら
//! [`PaneSession::touch`]で部品に描き直させる

use std::{cell::RefCell, collections::HashMap, rc::Rc};

use tokio::sync::watch;

use crate::selection::{self, Pos, Unit};
use crate::vt;

/// 選択範囲。両端は内容に付いて動く印なので、出力でスクロールバックが押し出されても
/// 同じ文字を指し続ける
pub(crate) struct Selected {
    start: vt::Anchor,
    end: vt::Anchor,
    rectangle: bool,
    /// 選んだときに代替スクリーンだったか。印は選んだときの画面に付くため、画面が
    /// 切り替わったら選択を見せない
    alternate: bool,
}

/// 選択のドラッグ中の状態
pub(crate) struct Drag {
    unit: Unit,
    /// 押した位置を単位に合わせて広げた範囲
    origin: (vt::Anchor, vt::Anchor),
    rectangle: bool,
}

/// 選択・検索の一致を塗る色。指定が無ければ描画側が端末の色から決める
#[derive(Clone, Copy, Default)]
pub struct Highlight {
    pub selection: Option<vt::Rgb>,
    pub search_hit: Option<vt::Rgb>,
}

/// 部品が描く端末1つ
pub struct PaneSession {
    /// 端末の芯（手元のPTYか、サーバーの端末の複製）
    pub core: niwaterm_term::Session,
    /// コピーモードのカーソル（履歴座標の桁, 行）。コピーモードでなければNone
    pub copy_cursor: Option<(u16, u64)>,
    /// コピーモードの検索に一致した箇所（履歴座標、両端を含む）
    pub copy_matches: Vec<((u16, u64), (u16, u64))>,
    /// 選択・検索の一致を塗る色（テーマから。端末の既定の色とは別に持つ）
    pub highlight: Highlight,
    selection: Option<Selected>,
    pub(crate) drag: Option<Drag>,
    /// Kitty graphicsの画像のdata URI（画像のkeyごと）。画面から消えた画像は捨てる
    pub(crate) images: HashMap<u64, String>,
    /// 中身が変わるたびに進む。描画部品がこれを見て描き直す
    changes: watch::Sender<u64>,
    /// 端末の既定の色（テーマ）。端末を作り直したときに付け直す
    colors: Option<vt::DefaultColors>,
}

/// 描画部品と共有するセッション。外すとNoneになり、描画部品はそれを見て空を描く
pub type Shared = Rc<RefCell<Option<PaneSession>>>;

thread_local! {
    static SESSIONS: RefCell<HashMap<u64, Shared>> = RefCell::default();
    static NEXT_ID: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

/// セッションを表へ載せ、`TerminalPane`の`session`へ渡す番号を返す
pub fn register(session: PaneSession) -> u64 {
    let id = NEXT_ID.with(|n| {
        let id = n.get() + 1;
        n.set(id);
        id
    });
    SESSIONS.with(|s| {
        s.borrow_mut()
            .insert(id, Rc::new(RefCell::new(Some(session))))
    });
    id
}

/// 番号のセッション。外したものはNone
pub fn get(id: u64) -> Option<Shared> {
    SESSIONS.with(|s| s.borrow().get(&id).cloned())
}

/// 番号のセッションを表から外して返す。描画部品が持っている側は空になる
pub fn unregister(id: u64) -> Option<PaneSession> {
    let shared = SESSIONS.with(|s| s.borrow_mut().remove(&id))?;
    shared.borrow_mut().take()
}

impl PaneSession {
    pub fn new(core: niwaterm_term::Session) -> Self {
        let (changes, _) = watch::channel(0);
        Self {
            core,
            copy_cursor: None,
            copy_matches: Vec::new(),
            highlight: Highlight::default(),
            selection: None,
            drag: None,
            images: HashMap::new(),
            changes,
            colors: None,
        }
    }

    /// 描き直しを知らせる
    pub fn touch(&self) {
        self.changes.send_modify(|n| *n = n.wrapping_add(1));
    }

    /// 描画部品が描き直すきっかけ
    pub(crate) fn subscribe(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }

    /// 端末の既定の色を変える。[`PaneSession::restore`]で端末を作り直した後も引き継ぐ
    pub fn set_default_colors(&mut self, colors: vt::DefaultColors) {
        self.core.term.set_default_colors(&colors);
        self.colors = Some(colors);
    }

    /// 複製の端末をスナップショットから作り直す
    pub fn restore(&mut self, snapshot: &[u8]) -> Result<(), String> {
        // 選択の両端は前の端末に付けた印で、新しい端末では引けない
        self.selection = None;
        self.drag = None;
        self.copy_matches.clear();
        self.core.restore(snapshot)?;
        if let Some(colors) = &self.colors {
            self.core.term.set_default_colors(colors);
        }
        Ok(())
    }

    /// 選択を外す
    pub fn clear_selection(&mut self) {
        self.selection = None;
    }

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
    pub(crate) fn start_selection(&mut self, at: (f32, f32), clicks: u32, rectangle: bool) {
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

    pub(crate) fn extend_selection(&mut self, at: (f32, f32)) {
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
    pub(crate) fn finish_drag(&mut self) -> bool {
        self.drag.take().is_some() && self.selection_span().is_some()
    }

    /// 履歴座標の範囲を（矩形でなく）選ぶ。コピーモードの選択に使う
    pub fn select(&mut self, start: Pos, end: Pos) {
        self.drag = None;
        self.set_selection((start, end), false);
    }

    /// コピーモードのカーソルのビューポート上の位置。画面の外ならNone
    pub(crate) fn copy_cursor_on_screen(&self) -> Option<(u16, u16)> {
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
    pub fn selection_range(&self) -> Option<(Pos, Pos)> {
        let (span, rectangle) = self.selection_span()?;
        (!rectangle).then_some(span)
    }

    pub fn selected_text(&self) -> Option<String> {
        let ((start, end), rectangle) = self.selection_span()?;
        let options = vt::RangeOptions {
            rectangle,
            unwrap: true,
            trim: true,
        };
        self.core.term.text_range(start, end, options)
    }

    /// カーソルのビューポート上の位置（桁, 行）。スクロールして画面の外にあるときは負や画面の高さ以上になる
    pub(crate) fn caret(&self) -> (u16, i64) {
        let (x, y) = self.core.term.cursor_position();
        let h = self.core.term.history();
        let active_top = h.total.saturating_sub(u64::from(self.core.term.size().1));
        (x, active_top as i64 + i64::from(y) - h.offset as i64)
    }

    /// ビューポートの行ごとの、選ばれている桁の範囲
    pub(crate) fn selected_columns(&self) -> Vec<Option<(u16, u16)>> {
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
    pub(crate) fn matched_columns(&self) -> Vec<Vec<(u16, u16)>> {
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
    pub(crate) fn update_images(&mut self) -> Vec<vt::KittyPlacement> {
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
    pub(crate) fn link_at(&mut self, (col, row): (u16, u16)) -> Option<(String, String)> {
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
    pub(crate) fn line_cells(&mut self, row: u16) -> Vec<String> {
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
