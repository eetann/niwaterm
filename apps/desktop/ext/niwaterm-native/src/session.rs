//! 端末セッションをJS側と描画部品へ渡す層。タブ1つにつき1つで、表示しているかどうかに関わらず
//! 出力を読み続ける。端末とPTYの芯は`niwaterm_term::Session`で、ここでは選択・コピーモードの
//! ような描画側の状態を足す。
//!
//! JS側は[`TermSession`]で作って操作し（packages/core/terminal-session.tsの`TerminalSession`の実体）、
//! 描画部品の`TerminalPane`は番号（[`TermSession::id`]）で同じセッションを引いて描く。
//! どちらもエンジンのスレッドで動くので、セッションの中身は番号で引ける表に置いて共有する。
//!
//! PTYの出力は読み取りスレッドからチャネルで届き、JS側が[`TermSession::pump`]で待って
//! エミュレータへ流し込む。流し込んだら`changes`を進め、描画部品はそれを見て描き直す。
//!
//! サーバーの端末の複製（ADR 0012、`ServerConnection.openReplica`で作る）も同じ`TermSession`で、
//! PTYの出力の代わりにサーバーから届く端末のストリームを`pump`で当てる。描画・選択・コピーモードは
//! 手元の複製の上で動き、入力だけがサーバーへ行く。

use std::{cell::RefCell, collections::HashMap, rc::Rc};

use niwaterm_protocol::stream::{Replicator, Update};
use niwaterm_term::{SpawnOptions, pty::PtyEvent};
use nsh_core::{JsonValue, prelude::*};
use serde_json::json;
use tokio::sync::{
    mpsc::{UnboundedReceiver, unbounded_channel},
    watch,
};

use crate::{
    server_conn::Channel,
    vt::{self, Scroll},
};

/// 選択範囲。両端は内容に付いて動く印なので、出力でスクロールバックが押し出されても
/// 同じ文字を指し続ける
pub struct Selected {
    pub start: vt::Anchor,
    pub end: vt::Anchor,
    pub rectangle: bool,
    /// 選んだときに代替スクリーンだったか。印は選んだときの画面に付くため、画面が
    /// 切り替わったら選択を見せない
    pub alternate: bool,
}

/// 選択のドラッグ中の状態
pub struct Drag {
    pub unit: crate::terminal_pane::selection::Unit,
    /// 押した位置を単位に合わせて広げた範囲
    pub origin: (vt::Anchor, vt::Anchor),
    pub rectangle: bool,
}

pub struct Session {
    /// 端末とPTY
    pub core: niwaterm_term::Session,
    pub selection: Option<Selected>,
    pub drag: Option<Drag>,
    /// コピーモードのカーソル（履歴座標の桁, 行）。コピーモードでなければNone
    pub copy_cursor: Option<(u16, u64)>,
    /// コピーモードの検索に一致した箇所（履歴座標、両端を含む）
    pub copy_matches: Vec<((u16, u64), (u16, u64))>,
    /// 選択・検索の一致を塗る色（テーマから。端末の既定の色とは別に持つ）
    pub highlight: Highlight,
    /// Kitty graphicsの画像のdata URI（画像のkeyごと）。画面から消えた画像は捨てる
    pub images: HashMap<u64, String>,
    /// 中身が変わるたびに進む。描画部品がこれを見て描き直す
    changes: watch::Sender<u64>,
    /// PTYを経由しない出来事（`pump`の外で起きたもの）。次の`pump`でJS側へ渡す
    pending: Vec<JsonValue>,
    /// 端末の既定の色（テーマ）。複製の端末を作り直したときに付け直す
    colors: Option<vt::DefaultColors>,
}

/// 選択・検索の一致を塗る色。指定が無ければ描画側が端末の色から決める
#[derive(Clone, Copy, Default)]
pub struct Highlight {
    pub selection: Option<vt::Rgb>,
    pub search_hit: Option<vt::Rgb>,
}

/// 描画部品と共有するセッション。閉じるとNoneになり、描画部品はそれを見て空を描く
pub type Shared = Rc<RefCell<Option<Session>>>;

thread_local! {
    static SESSIONS: RefCell<HashMap<u64, Shared>> = RefCell::default();
    static NEXT_ID: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

/// 番号のセッション。閉じたものはNone
pub fn get(id: u64) -> Option<Shared> {
    SESSIONS.with(|s| s.borrow().get(&id).cloned())
}

impl Session {
    /// 描き直しを知らせる
    pub fn touch(&self) {
        self.changes.send_modify(|n| *n = n.wrapping_add(1));
    }

    /// 描画部品が描き直すきっかけ
    pub fn subscribe(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }

    /// エミュレータへ流し込み、出来事をJS側へ渡す形にして返す
    fn feed(&mut self, data: &[u8]) -> Vec<JsonValue> {
        let mut out = Vec::new();
        for e in self.core.feed(data) {
            match e {
                // 芯がPTYへ送り済み
                vt::Event::WritePty(_) => {}
                vt::Event::Bell => out.push(json!({ "type": "bell" })),
                vt::Event::TitleChanged(title) => {
                    out.push(json!({ "type": "title", "title": title }))
                }
                vt::Event::PwdChanged(raw) => out.push(json!({ "type": "pwd", "raw": raw })),
                vt::Event::ClipboardWrite(bytes) => out.push(json!({
                    "type": "clipboard",
                    "text": String::from_utf8_lossy(&bytes),
                })),
                vt::Event::SemanticPrompt(p) => {
                    let kind = match p.kind {
                        vt::SemanticPromptKind::PromptStart => "promptStart",
                        vt::SemanticPromptKind::CommandEnd => "commandEnd",
                        vt::SemanticPromptKind::OutputStart => "outputStart",
                        _ => continue,
                    };
                    out.push(json!({ "type": "prompt", "kind": kind, "command": p.command }));
                }
                vt::Event::RenderHold(held) => {
                    if !held {
                        continue;
                    }
                    out.push(json!({ "type": "renderHold" }));
                }
            }
        }
        out
    }

    /// 複製の端末をスナップショットから作り直す
    fn restore(&mut self, snapshot: &[u8]) -> Result<(), String> {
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

    /// サーバーから届いた端末のストリームを複製へ当て、起きた出来事と、シェルが終わったなら
    /// その終了コードを返す。通し番号が合わなければ`writer`で送り直しを頼む
    fn apply_stream(
        &mut self,
        replicator: &mut Replicator,
        channel: &Channel,
        payloads: &[Vec<u8>],
    ) -> (Vec<JsonValue>, Option<Option<i32>>) {
        let mut events = Vec::new();
        for payload in payloads {
            match replicator.apply(payload) {
                Ok(None) => {}
                Ok(Some(Update::Snapshot(data))) => {
                    if let Err(e) = self.restore(&data) {
                        log::warn!("[server] failed to restore a snapshot: {e}");
                    }
                }
                Ok(Some(Update::Output(data))) => events.extend(self.feed(data)),
                Ok(Some(Update::Resize { cols, rows })) => {
                    if let Err(e) = self.core.follow_resize(cols, rows) {
                        log::warn!("[server] failed to follow a resize: {e}");
                    }
                }
                Ok(Some(Update::Exit(code))) => return (events, Some(code)),
                Err(e) => {
                    if replicator.request_resync() {
                        log::info!("[server] resyncing a terminal: {e}");
                        channel.writer.resync();
                    }
                }
            }
        }
        (events, None)
    }
}

/// `TermSession`の起動オプション（packages/core/terminal-session.tsの`PtyOptions`の一部）を読む。
/// 起動コマンド（`argv`）があればshellより優先する（コマンドのワンショット実行・WSLの`--cd`はアプリ側が組む）。
/// 環境変数は、タブの中から`niwa`がこのアプリへ繋ぐための変数の後ろに`env`を足す
fn parse_options(v: &JsonValue) -> Result<SpawnOptions, String> {
    let dim = |key: &str| {
        v.get(key)
            .and_then(JsonValue::as_u64)
            .and_then(|n| u16::try_from(n).ok())
            .filter(|n| *n > 0)
            .ok_or_else(|| format!("{key} must be a positive integer"))
    };
    let string = |key: &str| {
        v.get(key)
            .and_then(JsonValue::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    let mut env = crate::ipc_server::cli_connection_env();
    if let Some(m) = v.get("env").and_then(JsonValue::as_object) {
        env.extend(
            m.iter()
                .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned()))),
        );
    }
    Ok(SpawnOptions {
        shell: string("shell"),
        argv: v
            .get("argv")
            .and_then(JsonValue::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|s| s.as_str().map(str::to_owned))
                    .collect::<Vec<_>>()
            })
            .filter(|a| !a.is_empty()),
        cols: dim("cols")?,
        rows: dim("rows")?,
        cwd: string("cwd"),
        env,
        max_scrollback: v.get("maxScrollback").and_then(JsonValue::as_u64),
    })
}

/// PTYからの知らせ
enum Incoming {
    Output(Vec<u8>),
    Exit(Option<i32>),
}

/// 端末の中身がどこから届くか
enum Source {
    Pty(UnboundedReceiver<Incoming>),
    /// サーバーの端末のストリーム（チャネルのペイロード）
    Server(UnboundedReceiver<Vec<u8>>, Replicator),
}

/// 端末セッション1つ。捨てるとPTYを止める（複製ならチャネルを閉じる）。
#[class]
pub struct TermSession {
    id: u64,
    /// 待っている`pump`が持ち出している間はNone
    source: Option<Source>,
    /// 複製が使うサーバーのチャネル。捨てると受け口を外す
    channel: Option<Channel>,
    closed: bool,
}

impl TermSession {
    fn with<R>(&self, f: impl FnOnce(&mut Session) -> R) -> Option<R> {
        let s = get(self.id)?;
        let mut guard = s.borrow_mut();
        guard.as_mut().map(f)
    }

    fn shutdown(&mut self) {
        if self.closed {
            return;
        }
        self.closed = true;
        self.channel = None;
        let removed = SESSIONS.with(|s| s.borrow_mut().remove(&self.id));
        if let Some(shared) = removed
            && let Some(s) = shared.borrow_mut().take()
        {
            s.core.kill();
            // 描画部品は送り口が無くなったのを見て、空になったセッションを描き直す
            drop(s);
        }
    }

    fn register(core: niwaterm_term::Session, source: Source, channel: Option<Channel>) -> Self {
        let id = NEXT_ID.with(|n| {
            let id = n.get() + 1;
            n.set(id);
            id
        });
        let (changes, _) = watch::channel(0);
        let session = Session {
            core,
            selection: None,
            drag: None,
            copy_cursor: None,
            copy_matches: Vec::new(),
            highlight: Highlight::default(),
            images: HashMap::new(),
            changes,
            pending: Vec::new(),
            colors: None,
        };
        SESSIONS.with(|s| {
            s.borrow_mut()
                .insert(id, Rc::new(RefCell::new(Some(session))))
        });
        Self {
            id,
            source: Some(source),
            channel,
            closed: false,
        }
    }

    /// サーバーの端末の複製を作る（`ServerConnection.openReplica`）。`options`は`{ cols, rows, maxScrollback? }`
    pub(crate) fn replica(
        channel: Channel,
        incoming: UnboundedReceiver<Vec<u8>>,
        options: &JsonValue,
    ) -> Result<Self, String> {
        let dim = |key: &str| {
            options
                .get(key)
                .and_then(JsonValue::as_u64)
                .and_then(|n| u16::try_from(n).ok())
                .filter(|n| *n > 0)
                .ok_or_else(|| format!("{key} must be a positive integer"))
        };
        let writer = channel.writer.clone();
        let core = niwaterm_term::Session::replica(
            dim("cols")?,
            dim("rows")?,
            options.get("maxScrollback").and_then(JsonValue::as_u64),
            move |data| writer.input(data),
        )?;
        Ok(Self::register(
            core,
            Source::Server(incoming, Replicator::default()),
            Some(channel),
        ))
    }

    /// PTYの出力を待って流し込む。溜まっている分はまとめて1回で流し込む
    async fn pump_pty(
        this: &Instance<Self>,
        mut rx: UnboundedReceiver<Incoming>,
    ) -> Option<(Vec<JsonValue>, Option<Option<i32>>)> {
        let first = rx.recv().await;
        if this.is_disposed() {
            return None;
        }
        let mut chunk = Vec::new();
        let mut exit = None;
        let mut next = first;
        loop {
            match next {
                Some(Incoming::Output(data)) => chunk.extend_from_slice(&data),
                Some(Incoming::Exit(code)) => {
                    exit = Some(code);
                    break;
                }
                None => break,
            }
            next = rx.try_recv().ok();
            if next.is_none() {
                break;
            }
        }
        this.with_mut(|s| {
            s.source = Some(Source::Pty(rx));
            s.with(|session| {
                let mut events = std::mem::take(&mut session.pending);
                if !chunk.is_empty() {
                    events.extend(session.feed(&chunk));
                }
                session.touch();
                (events, exit)
            })
        })
    }

    /// サーバーから届いた端末のストリームを待って複製へ当てる。接続が切れたらNone
    async fn pump_server(
        this: &Instance<Self>,
        mut rx: UnboundedReceiver<Vec<u8>>,
        mut replicator: Replicator,
    ) -> Option<(Vec<JsonValue>, Option<Option<i32>>)> {
        let first = rx.recv().await?;
        if this.is_disposed() {
            return None;
        }
        let mut payloads = vec![first];
        while let Ok(next) = rx.try_recv() {
            payloads.push(next);
        }
        this.with_mut(|s| {
            let channel = s.channel.take()?;
            let result = s.with(|session| {
                let mut events = std::mem::take(&mut session.pending);
                let (more, exit) = session.apply_stream(&mut replicator, &channel, &payloads);
                events.extend(more);
                session.touch();
                (events, exit)
            });
            s.channel = Some(channel);
            s.source = Some(Source::Server(rx, replicator));
            result
        })
    }
}

impl Drop for TermSession {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[class]
impl TermSession {
    /// `{ shell?, argv?, cols, rows, cwd?, env?, maxScrollback? }`でシェルを起動する。
    pub fn new(options: JsonValue) -> Result<Self, String> {
        let (tx, rx) = unbounded_channel();
        let core = niwaterm_term::Session::spawn(parse_options(&options)?, move |event| {
            let _ = tx.send(match event {
                PtyEvent::Output(data) => Incoming::Output(data),
                PtyEvent::Exit(code) => Incoming::Exit(code),
            });
        })?;
        Ok(Self::register(core, Source::Pty(rx), None))
    }

    /// 描画部品（`TerminalPane`の`session`）へ渡す番号。
    pub fn id(&self) -> f64 {
        self.id as f64
    }

    /// サーバーの端末の複製か（`ServerConnection.openReplica`で作ったか）。
    pub fn is_replica(&self) -> bool {
        self.channel.is_some()
    }

    /// 次の出力を待ってエミュレータへ流し込み、起きた出来事を返す:
    /// `{ events: [{ type: "bell" | "title" | "pwd" | "clipboard" | "prompt" | "renderHold", ... }] }`、
    /// シェルが終わったら`{ exit: code | null }`、閉じたらnull。
    /// 複製なら、サーバーから届いたスナップショット・出力・大きさの変化を当てる。サーバーとの接続が切れてもnull
    pub async fn pump(this: Instance<Self>) -> JsonValue {
        let Some(source) = this.with_mut(|s| s.source.take()) else {
            return JsonValue::Null;
        };
        let result = match source {
            Source::Pty(rx) => Self::pump_pty(&this, rx).await,
            Source::Server(rx, replicator) => Self::pump_server(&this, rx, replicator).await,
        };
        let Some((events, exit)) = result else {
            return JsonValue::Null;
        };
        match exit {
            Some(code) => json!({ "events": events, "exit": code }),
            None => json!({ "events": events }),
        }
    }

    /// 入力としてPTYへ書く。遡って見ている間なら最新の行へ戻す。
    pub fn write(&mut self, data: String) {
        self.with(|s| {
            if s.core.type_in(data.as_bytes()) {
                s.touch();
            }
        });
    }

    /// 貼り付け。ブラケットペーストが有効なら囲んで送る。
    pub fn paste(&mut self, text: String) {
        self.with(|s| {
            let bytes = s.core.term.encode_paste(&text);
            if s.core.type_in(&bytes) {
                s.touch();
            }
        });
    }

    /// シェルがブラケットペーストを有効にしているか（入力を受け取れる状態の合図）。
    pub fn bracketed_paste(&self) -> bool {
        self.with(|s| s.core.term.dec_mode(2004)).unwrap_or(false)
    }

    /// 桁数・行数とセルの寸法（ピクセル）を合わせる。桁数・行数が変わったらtrue。
    pub fn resize(&mut self, cols: f64, rows: f64, cell_width: f64, cell_height: f64) -> bool {
        let (Ok(cols), Ok(rows)) = (u16::try_from(cols as i64), u16::try_from(rows as i64)) else {
            return false;
        };
        if cols == 0 || rows == 0 {
            return false;
        }
        let cell = vt::CellSize {
            width: cell_width.max(1.0) as u32,
            height: cell_height.max(1.0) as u32,
        };
        self.with(|s| {
            let changed = s.core.fit(cols, rows, cell);
            if changed {
                s.touch();
            }
            changed
        })
        .unwrap_or(false)
    }

    /// 桁数・行数。
    pub fn size(&self) -> Vec<f64> {
        self.with(|s| {
            let (c, r) = s.core.term.size();
            vec![f64::from(c), f64::from(r)]
        })
        .unwrap_or_default()
    }

    /// スクロールバックの行数の上限を変える。下げたら超えた分は捨てる。
    pub fn set_max_scrollback(&mut self, lines: f64) {
        self.with(|s| s.core.term.set_scrollback_limit(lines.max(0.0) as u64));
    }

    /// 既定の色（テーマ）を`{ foreground, background, cursor?, ansiColors?, selection?, searchHit? }`
    /// （`#rrggbb`）で変える。ansiColorsの0〜15で足りない分はxtermの色のまま。
    pub fn set_colors(&mut self, colors: JsonValue) -> Result<(), String> {
        let highlight = Highlight {
            selection: colors
                .get("selection")
                .and_then(JsonValue::as_str)
                .and_then(vt::parse_hex),
            search_hit: colors
                .get("searchHit")
                .and_then(JsonValue::as_str)
                .and_then(vt::parse_hex),
        };
        let colors = parse_colors(&colors)?;
        self.with(|s| {
            s.highlight = highlight;
            s.core.term.set_default_colors(&colors);
            s.colors = Some(colors);
            s.touch();
        });
        Ok(())
    }

    /// 行数ぶん遡る（負）・進む（正）。
    pub fn scroll(&mut self, delta: f64) {
        self.with(|s| {
            s.core.term.scroll(Scroll::Delta(delta as isize));
            s.touch();
        });
    }

    /// スクロールバックの先頭へ。
    pub fn scroll_to_top(&mut self) {
        self.with(|s| {
            s.core.term.scroll(Scroll::Top);
            s.touch();
        });
    }

    /// 最新の行へ。
    pub fn scroll_to_bottom(&mut self) {
        self.with(|s| {
            s.core.term.scroll(Scroll::Bottom);
            s.touch();
        });
    }

    /// 画面の文字。`lines`がnullなら見えている範囲、数なら末尾からその行数、"all"ならスクロールバックの先頭から。
    pub fn dump_text(&mut self, lines: JsonValue) -> String {
        self.with(|s| s.core.term.capture(capture_range(&lines)))
            .unwrap_or_default()
    }

    /// 履歴の`[総行数, ビューポートの先頭の行, ビューポートの行数]`（コピーモード用）。
    pub fn history(&self) -> Vec<f64> {
        self.with(|s| {
            let h = s.core.term.history();
            vec![h.total as f64, h.offset as f64, h.len as f64]
        })
        .unwrap_or_else(|| vec![0.0, 0.0, 0.0])
    }

    /// カーソルの`[桁, 履歴座標の行]`。
    pub fn cursor(&self) -> Vec<f64> {
        self.with(|s| {
            let (x, y) = s.core.term.cursor_position();
            let h = s.core.term.history();
            let top = h.total.saturating_sub(u64::from(s.core.term.size().1));
            vec![f64::from(x), (top + u64::from(y)) as f64]
        })
        .unwrap_or_else(|| vec![0.0, 0.0])
    }

    /// ビューポートの先頭を履歴座標の行`row`へ。
    pub fn scroll_to_row(&mut self, row: f64) {
        self.with(|s| {
            s.core.term.scroll(Scroll::Row(row.max(0.0) as u64));
            s.touch();
        });
    }

    /// 履歴座標の範囲（両端を含む）の文字。`unwrap`で折り返しを1行に、`trim`で行末の空白を落とす。
    pub fn text_range(
        &self,
        start_x: f64,
        start_y: f64,
        end_x: f64,
        end_y: f64,
        unwrap: bool,
        trim: bool,
    ) -> String {
        self.with(|s| {
            s.core.term.text_range(
                (start_x.max(0.0) as u16, start_y.max(0.0) as u64),
                (end_x.max(0.0) as u16, end_y.max(0.0) as u64),
                vt::RangeOptions {
                    rectangle: false,
                    unwrap,
                    trim,
                },
            )
        })
        .flatten()
        .unwrap_or_default()
    }

    /// 履歴座標の行`from`から`direction`（"up" | "down"）へ、OSC 133のプロンプトを探す。
    /// `{ row, inputRow }`か、無ければnull
    pub fn find_prompt(&self, from: f64, direction: String) -> JsonValue {
        let direction = if direction == "up" {
            vt::Direction::Up
        } else {
            vt::Direction::Down
        };
        self.with(|s| s.core.term.find_prompt(from.max(0.0) as u64, direction))
            .flatten()
            .map_or(
                JsonValue::Null,
                |p| json!({ "row": p.row, "inputRow": p.input_row }),
            )
    }

    /// `needle`の一致を履歴座標の`[{ start: { x, y }, end: { x, y } }]`で返す。
    /// `scope`が"viewport"ならビューポートに掛かるものだけ、それ以外は全体
    pub fn search(&mut self, needle: String, scope: String) -> JsonValue {
        let scope = if scope == "viewport" {
            vt::SearchScope::Viewport
        } else {
            vt::SearchScope::All
        };
        let found = self
            .with(|s| s.core.term.search(&needle, scope))
            .unwrap_or_default();
        JsonValue::Array(
            found
                .iter()
                .map(|m| {
                    json!({
                        "start": { "x": m.start.0, "y": m.start.1 },
                        "end": { "x": m.end.0, "y": m.end.1 },
                    })
                })
                .collect(),
        )
    }

    /// コピーモードのカーソルと選択範囲、検索の一致箇所を
    /// `{ cursor: { x, y } | null, range: { start, end } | null, matches?: [{ start, end }] }`
    /// （履歴座標、両端を含む）で描かせる。nullでコピーモードの表示をやめ、選択も外す
    pub fn set_copy_mode(&mut self, state: JsonValue) {
        let point = |v: Option<&JsonValue>| {
            let v = v?;
            Some((
                v.get("x")?.as_f64()?.max(0.0) as u16,
                v.get("y")?.as_f64()?.max(0.0) as u64,
            ))
        };
        self.with(|s| {
            if state.is_null() {
                s.copy_cursor = None;
                s.copy_matches.clear();
                s.selection = None;
            } else {
                s.copy_cursor = point(state.get("cursor"));
                s.copy_matches = state
                    .get("matches")
                    .and_then(JsonValue::as_array)
                    .map(|list| {
                        list.iter()
                            .filter_map(|m| Some((point(m.get("start"))?, point(m.get("end"))?)))
                            .collect()
                    })
                    .unwrap_or_default();
                let range = state.get("range");
                match (
                    point(range.and_then(|r| r.get("start"))),
                    point(range.and_then(|r| r.get("end"))),
                ) {
                    (Some(start), Some(end)) => s.select(start, end),
                    _ => s.selection = None,
                }
            }
            s.touch();
        });
    }

    /// 選択範囲の両端（履歴座標、両端を含む）を`{ start: { x, y }, end: { x, y } }`で。
    /// 選択が無ければnull
    pub fn selection_range(&self) -> JsonValue {
        self.with(|s| s.selection_range())
            .flatten()
            .map_or(JsonValue::Null, |((sx, sy), (ex, ey))| {
                json!({ "start": { "x": sx, "y": sy }, "end": { "x": ex, "y": ey } })
            })
    }

    /// 選択中の文字。選択が無ければnull。
    pub fn selected_text(&self) -> Option<String> {
        self.with(|s| s.selected_text()).flatten()
    }

    /// PTYを経由せず画面へ直接書く（終わったタブへの案内）。
    pub fn show_notice(&mut self, text: String) {
        self.with(|s| {
            let events = s.feed(text.as_bytes());
            s.pending.extend(events);
            s.touch();
        });
    }

    /// シェルを止める。以降の`pump`はnull。
    pub fn close(&mut self) {
        self.shutdown();
    }
}

fn parse_colors(v: &JsonValue) -> Result<vt::DefaultColors, String> {
    let color = |key: &str| {
        v.get(key)
            .and_then(JsonValue::as_str)
            .and_then(vt::parse_hex)
    };
    let foreground = color("foreground").ok_or("foreground must be #rrggbb")?;
    let background = color("background").ok_or("background must be #rrggbb")?;
    let mut ansi = [vt::Rgb::default(); 16];
    ansi.copy_from_slice(&vt::xterm_palette()[..16]);
    if let Some(list) = v.get("ansiColors").and_then(JsonValue::as_array) {
        for (slot, value) in ansi.iter_mut().zip(list) {
            if let Some(rgb) = value.as_str().and_then(vt::parse_hex) {
                *slot = rgb;
            }
        }
    }
    Ok(vt::DefaultColors::new(
        foreground,
        background,
        color("cursor"),
        &ansi,
    ))
}

/// `tab capture`の範囲（`"all"`・行数・それ以外は画面だけ）
fn capture_range(lines: &JsonValue) -> vt::Capture {
    match lines {
        JsonValue::String(s) if s == "all" => vt::Capture::All,
        JsonValue::Number(n) => n.as_u64().map_or(vt::Capture::Screen, vt::Capture::Last),
        _ => vt::Capture::Screen,
    }
}

#[cfg(test)]
mod tests {
    use niwaterm_protocol::stream::ServerMessage;

    use super::*;

    fn snapshot_of(cols: u16, rows: u16, data: &[u8]) -> Vec<u8> {
        let mut canon = vt::Terminal::new(cols, rows, 1000, |_| {}).unwrap();
        canon.track_continuation();
        canon.write(data);
        canon.snapshot().unwrap()
    }

    fn snapshot_frames(seq: u64, snapshot: &[u8]) -> Vec<Vec<u8>> {
        let mut out = vec![
            ServerMessage::SnapshotBegin {
                seq,
                length: snapshot.len() as u64,
            }
            .encode(),
        ];
        // 分けて届いても繋いでから復元する
        for chunk in snapshot.chunks(snapshot.len().div_ceil(2)) {
            out.push(ServerMessage::SnapshotData(chunk).encode());
        }
        out
    }

    #[test]
    fn replica_applies_snapshot_output_resize_and_resyncs_on_gaps() {
        let (channel, sent) = Channel::detached(5);
        let (rx_tx, rx) = unbounded_channel();
        drop(rx_tx);
        let options = json!({ "cols": 80, "rows": 24 });
        let mut term = TermSession::replica(channel, rx, &options).unwrap();
        assert!(term.is_replica());
        let shared = get(term.id).unwrap();
        let mut replicator = Replicator::default();
        let apply = |term: &mut TermSession, r: &mut Replicator, payloads: &[Vec<u8>]| {
            let channel = term.channel.take().unwrap();
            let result = shared
                .borrow_mut()
                .as_mut()
                .unwrap()
                .apply_stream(r, &channel, payloads);
            term.channel = Some(channel);
            result
        };
        let text = || shared.borrow_mut().as_mut().unwrap().core.term.text();

        // 選択は前の端末に付けた印なので、作り直したら外れる
        term.with(|s| s.select((0, 0), (3, 0)));
        assert!(term.selected_text().is_some());
        let mut payloads = snapshot_frames(100, &snapshot_of(40, 10, b"restored\r\n"));
        payloads.push(
            ServerMessage::Output {
                seq: 100,
                data: b"more",
            }
            .encode(),
        );
        payloads.push(
            ServerMessage::Resize {
                seq: 104,
                cols: 30,
                rows: 8,
            }
            .encode(),
        );
        let (_, exit) = apply(&mut term, &mut replicator, &payloads);
        assert_eq!(exit, None);
        assert!(text().contains("restored\nmore"), "{}", text());
        assert_eq!(term.size(), vec![30.0, 8.0]);
        assert!(term.selected_text().is_none());

        // 通し番号が飛んだら送り直しを1回だけ頼み、届くまでの出力は当てない
        let gap = ServerMessage::Output {
            seq: 200,
            data: b"lost",
        }
        .encode();
        let late = ServerMessage::Output {
            seq: 204,
            data: b"late",
        }
        .encode();
        apply(&mut term, &mut replicator, &[gap, late]);
        let resync = sent.try_recv().unwrap();
        assert_eq!(resync, frame_bytes(5, &[2]));
        assert!(sent.try_recv().is_err());
        assert!(!text().contains("late"));

        let (_, exit) = apply(
            &mut term,
            &mut replicator,
            &[ServerMessage::Exit(Some(0)).encode()],
        );
        assert_eq!(exit, Some(Some(0)));

        // 入力はチャネルへ送る
        term.write("ls\r".into());
        assert_eq!(sent.try_recv().unwrap(), frame_bytes(5, b"\x01ls\r"));
        term.close();
        assert!(get(term.id).is_none());
    }

    fn frame_bytes(channel: u32, payload: &[u8]) -> Vec<u8> {
        niwaterm_protocol::frame::encode(channel, payload)
    }
}
