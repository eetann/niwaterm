//! 端末セッション（PTY＋エミュレータ）。タブ1つにつき1つで、表示しているかどうかに関わらず
//! 出力を読み続ける。
//!
//! JS側は[`TermSession`]で作って操作し（src/core/terminal-session.tsの`TerminalSession`の実体）、
//! 描画部品の`TerminalPane`は番号（[`TermSession::id`]）で同じセッションを引いて描く。
//! どちらもエンジンのスレッドで動くので、セッションの中身は番号で引ける表に置いて共有する。
//!
//! PTYの出力は読み取りスレッドからチャネルで届き、JS側が[`TermSession::pump`]で待って
//! エミュレータへ流し込む。流し込んだら`changes`を進め、描画部品はそれを見て描き直す。

use std::{
    cell::RefCell,
    collections::HashMap,
    path::PathBuf,
    rc::Rc,
    sync::{Arc, Mutex},
};

use nsh_core::{JsonValue, prelude::*};
use serde_json::json;
use tokio::sync::{
    mpsc::{UnboundedReceiver, unbounded_channel},
    watch,
};

use crate::{
    pty::{self, Pty, PtyCommand, PtyEvent, PtySize},
    vt::{self, Scroll},
};

/// スクロールバックの行数の既定値
const SCROLLBACK: u64 = 10_000;

/// libghostty-vtのコールバックから受け取った出来事を、`write`の後でまとめて処理するための入れ物
type EventQueue = Arc<Mutex<Vec<vt::Event>>>;

fn take_events(queue: &EventQueue) -> Vec<vt::Event> {
    std::mem::take(&mut *queue.lock().unwrap_or_else(|e| e.into_inner()))
}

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
    pub term: vt::Terminal,
    queue: EventQueue,
    pty: Option<Pty>,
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
        self.term.write(data);
        let mut out = Vec::new();
        for e in take_events(&self.queue) {
            match e {
                vt::Event::WritePty(bytes) => self.send_bytes(&bytes),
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

    pub fn send(&self, data: &str) {
        self.send_bytes(data.as_bytes());
    }

    pub fn send_bytes(&self, data: &[u8]) {
        if let Some(p) = &self.pty
            && !data.is_empty()
        {
            p.write(data);
        }
    }

    /// 利用者の入力（キー・確定した文字・貼り付け）を送る。遡って見ている間なら最新の行へ戻し、
    /// 戻したかを返す（呼び出し側が再描画する）
    pub fn type_in(&mut self, data: &[u8]) -> bool {
        self.send_bytes(data);
        if data.is_empty() || self.term.viewport_pinned() {
            return false;
        }
        self.term.scroll(Scroll::Bottom);
        true
    }

    /// 桁数・行数が変わっていれば端末とPTYへ伝え、変わったかを返す
    pub fn fit(&mut self, cols: u16, rows: u16, cell: vt::CellSize) -> bool {
        let changed = self.term.size() != (cols, rows);
        // セルの寸法（ピクセル単位の報告に使う）だけが変わることもあるので、端末へは必ず伝える
        let _ = self.term.resize(cols, rows, cell);
        if changed && let Some(p) = &self.pty {
            let _ = p.resize(PtySize { cols, rows });
        }
        self.flush_replies();
        changed
    }

    /// エミュレータが積んだPTYへの返事を送る。他の出来事は次の`feed`まで残す。
    ///
    /// DEC 2048（リサイズの報告）を有効にしたnvim等はSIGWINCHを見ないので、出力が来て`feed`が
    /// 流すまで待つと、その間ずっと前の大きさのまま描き続ける
    fn flush_replies(&self) {
        let events = take_events(&self.queue);
        let mut rest = Vec::new();
        for e in events {
            match e {
                vt::Event::WritePty(bytes) => self.send_bytes(&bytes),
                other => rest.push(other),
            }
        }
        self.queue
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .splice(0..0, rest);
    }
}

/// `TermSession`の起動オプション（src/core/terminal-session.tsの`PtyOptions`の一部）
#[derive(Debug, Default)]
struct Options {
    shell: Option<String>,
    /// 起動コマンドそのもの。あればshellより優先する（コマンドのワンショット実行・WSLの`--cd`はアプリ側が組む）
    argv: Option<Vec<String>>,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    env: Vec<(String, String)>,
    max_scrollback: Option<u64>,
}

impl Options {
    fn parse(v: &JsonValue) -> Result<Self, String> {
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
        let env = v
            .get("env")
            .and_then(JsonValue::as_object)
            .map(|m| {
                m.iter()
                    .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned())))
                    .collect()
            })
            .unwrap_or_default();
        Ok(Self {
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
}

/// PTYからの知らせ
enum Incoming {
    Output(Vec<u8>),
    Exit(Option<i32>),
}

/// 端末セッション1つ。捨てるとPTYを止める。
#[class]
pub struct TermSession {
    id: u64,
    /// 待っている`pump`が持ち出している間はNone
    incoming: Option<UnboundedReceiver<Incoming>>,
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
        let removed = SESSIONS.with(|s| s.borrow_mut().remove(&self.id));
        if let Some(shared) = removed
            && let Some(s) = shared.borrow_mut().take()
        {
            if let Some(p) = &s.pty {
                p.kill();
            }
            // 描画部品は送り口が無くなったのを見て、空になったセッションを描き直す
            drop(s);
        }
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
        let opts = Options::parse(&options)?;
        let queue: EventQueue = Arc::default();
        let sink = queue.clone();
        let scrollback = opts.max_scrollback.unwrap_or(SCROLLBACK);
        let mut term = vt::Terminal::new(opts.cols, opts.rows, scrollback, move |e| {
            sink.lock().unwrap_or_else(|e| e.into_inner()).push(e);
        })?;
        let _ = term.resize(
            opts.cols,
            opts.rows,
            vt::CellSize {
                width: 8,
                height: 18,
            },
        );

        let argv = opts
            .argv
            .unwrap_or_else(|| pty::shell_command(opts.shell.as_deref(), cfg!(windows)));
        let mut extra = crate::ipc_server::cli_connection_env();
        extra.extend(opts.env);
        let env = pty::build_env(
            std::env::vars_os(),
            &argv,
            "xterm-256color",
            &extra,
            &pty::process_env_context(),
        );
        let (tx, rx) = unbounded_channel();
        let pty = Pty::spawn(
            PtyCommand {
                argv,
                cwd: opts.cwd.map(PathBuf::from),
                env,
                size: PtySize {
                    cols: opts.cols,
                    rows: opts.rows,
                },
            },
            move |event| {
                let _ = tx.send(match event {
                    PtyEvent::Output(data) => Incoming::Output(data),
                    PtyEvent::Exit(code) => Incoming::Exit(code),
                });
            },
        )
        .map_err(|e| e.to_string())?;

        let id = NEXT_ID.with(|n| {
            let id = n.get() + 1;
            n.set(id);
            id
        });
        let (changes, _) = watch::channel(0);
        let session = Session {
            term,
            queue,
            pty: Some(pty),
            selection: None,
            drag: None,
            copy_cursor: None,
            copy_matches: Vec::new(),
            highlight: Highlight::default(),
            images: HashMap::new(),
            changes,
            pending: Vec::new(),
        };
        SESSIONS.with(|s| {
            s.borrow_mut()
                .insert(id, Rc::new(RefCell::new(Some(session))))
        });
        Ok(Self {
            id,
            incoming: Some(rx),
            closed: false,
        })
    }

    /// 描画部品（`TerminalPane`の`session`）へ渡す番号。
    pub fn id(&self) -> f64 {
        self.id as f64
    }

    /// 次の出力を待ってエミュレータへ流し込み、起きた出来事を返す:
    /// `{ events: [{ type: "bell" | "title" | "pwd" | "clipboard" | "prompt" | "renderHold", ... }] }`、
    /// シェルが終わったら`{ exit: code | null }`、閉じたらnull。
    pub async fn pump(this: Instance<Self>) -> JsonValue {
        let Some(mut rx) = this.with_mut(|s| s.incoming.take()) else {
            return JsonValue::Null;
        };
        let first = rx.recv().await;
        if this.is_disposed() {
            return JsonValue::Null;
        }
        let mut chunk = Vec::new();
        let mut exit = None;
        let mut next = first;
        // 溜まっている分をまとめて1回で流し込む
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
        let result = this.with_mut(|s| {
            s.incoming = Some(rx);
            s.with(|session| {
                let mut events = std::mem::take(&mut session.pending);
                if !chunk.is_empty() {
                    events.extend(session.feed(&chunk));
                }
                session.touch();
                events
            })
        });
        let Some(events) = result else {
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
            if s.type_in(data.as_bytes()) {
                s.touch();
            }
        });
    }

    /// 貼り付け。ブラケットペーストが有効なら囲んで送る。
    pub fn paste(&mut self, text: String) {
        self.with(|s| {
            let bytes = s.term.encode_paste(&text);
            if s.type_in(&bytes) {
                s.touch();
            }
        });
    }

    /// シェルがブラケットペーストを有効にしているか（入力を受け取れる状態の合図）。
    pub fn bracketed_paste(&self) -> bool {
        self.with(|s| s.term.dec_mode(2004)).unwrap_or(false)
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
            let changed = s.fit(cols, rows, cell);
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
            let (c, r) = s.term.size();
            vec![f64::from(c), f64::from(r)]
        })
        .unwrap_or_default()
    }

    /// スクロールバックの行数の上限を変える。下げたら超えた分は捨てる。
    pub fn set_max_scrollback(&mut self, lines: f64) {
        self.with(|s| s.term.set_scrollback_limit(lines.max(0.0) as u64));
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
            s.term.set_default_colors(&colors);
            s.touch();
        });
        Ok(())
    }

    /// 行数ぶん遡る（負）・進む（正）。
    pub fn scroll(&mut self, delta: f64) {
        self.with(|s| {
            s.term.scroll(Scroll::Delta(delta as isize));
            s.touch();
        });
    }

    /// スクロールバックの先頭へ。
    pub fn scroll_to_top(&mut self) {
        self.with(|s| {
            s.term.scroll(Scroll::Top);
            s.touch();
        });
    }

    /// 最新の行へ。
    pub fn scroll_to_bottom(&mut self) {
        self.with(|s| {
            s.term.scroll(Scroll::Bottom);
            s.touch();
        });
    }

    /// 画面の文字。`lines`がnullなら見えている範囲、数なら末尾からその行数、"all"ならスクロールバックの先頭から。
    pub fn dump_text(&mut self, lines: JsonValue) -> String {
        self.with(|s| dump_text(&mut s.term, &lines))
            .unwrap_or_default()
    }

    /// 履歴の`[総行数, ビューポートの先頭の行, ビューポートの行数]`（コピーモード用）。
    pub fn history(&self) -> Vec<f64> {
        self.with(|s| {
            let h = s.term.history();
            vec![h.total as f64, h.offset as f64, h.len as f64]
        })
        .unwrap_or_else(|| vec![0.0, 0.0, 0.0])
    }

    /// カーソルの`[桁, 履歴座標の行]`。
    pub fn cursor(&self) -> Vec<f64> {
        self.with(|s| {
            let (x, y) = s.term.cursor_position();
            let h = s.term.history();
            let top = h.total.saturating_sub(u64::from(s.term.size().1));
            vec![f64::from(x), (top + u64::from(y)) as f64]
        })
        .unwrap_or_else(|| vec![0.0, 0.0])
    }

    /// ビューポートの先頭を履歴座標の行`row`へ。
    pub fn scroll_to_row(&mut self, row: f64) {
        self.with(|s| {
            s.term.scroll(Scroll::Row(row.max(0.0) as u64));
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
            s.term.text_range(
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
        self.with(|s| s.term.find_prompt(from.max(0.0) as u64, direction))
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
            .with(|s| s.term.search(&needle, scope))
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

/// `tab capture`の範囲で画面の文字を取り出す。末尾から遡るので、遡って見ている間でも
/// 「最新の出力から何行」の意味になる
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

fn dump_text(term: &mut vt::Terminal, lines: &JsonValue) -> String {
    let start = match lines {
        JsonValue::String(s) if s == "all" => 0,
        JsonValue::Number(n) => match n.as_u64() {
            Some(n) => term.history().total.max(1).saturating_sub(n),
            None => return term.text(),
        },
        _ => return term.text(),
    };
    let total = term.history().total.max(1);
    let (cols, _) = term.size();
    term.text_range(
        (0, start),
        (cols.saturating_sub(1), total - 1),
        vt::RangeOptions::default(),
    )
    .unwrap_or_default()
}
