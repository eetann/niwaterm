//! libghostty-vtのターミナルエミュレータ。PTYの出力を流し込み、描画用の画面（`Frame`）を
//! `RenderState`のAPIで読み出す。
//!
//! - libghostty-vtは`vendor/libghostty/`にビルドしたものを実行時に読み込む（`ffi`）
//! - 端末で起きたこと（PTYへの応答・ベル・タイトル・OSC 7・OSC 52・OSC 133・同期出力）は、
//!   `Terminal::new`へ渡したコールバックへ`Event`で届く。コールバックは`write`の中から
//!   同期的に呼ばれるので、重い処理はせずに送り先へ渡すだけにする
//! - 行の座標は特に断りが無ければ「履歴座標」（`History`）。スクロールバックの先頭を0とし、
//!   設定した行数を超えた古い行は見せない

mod colors;
mod ffi;
mod frame;
mod kitty;
mod mouse;
mod search;
#[cfg(test)]
mod tests;

use std::ffi::c_void;
use std::time::{Duration, Instant};

pub use colors::{DefaultColors, parse_hex, xterm_palette};
pub use frame::{Cell, CellStyle, CellWidth, Cursor, CursorShape, Frame, Line, Rgb};
pub use kitty::{KittyImage, KittyPlacement};
pub use mouse::{Mods, MouseAction, MouseButton, MouseInput};
pub use search::{SearchMatch, SearchScope};

/// 端末から呼び出し側へ知らせる出来事。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    /// DSRなどの問い合わせへの応答。そのままPTYへ書く
    WritePty(Vec<u8>),
    /// BEL（0x07）
    Bell,
    /// OSC 0・OSC 2で変わったタイトル（空文字列は「タイトルなし」）
    TitleChanged(String),
    /// OSC 7・OSC 9・OSC 1337で報告されたカレントディレクトリ。libghostty-vtはURIを解釈しないので、
    /// OSC 7なら`file://host/path`のまま届く。空の報告は届けない
    PwdChanged(String),
    /// OSC 52・OSC 5522でのクリップボードへの書き込み。text/plainの表現（無ければ先頭の表現）
    ClipboardWrite(Vec<u8>),
    /// シェル統合のOSC 133
    SemanticPrompt(SemanticPrompt),
    /// 同期出力（DEC 2026）で描画の保留が始まった（true）・終わった（false）
    RenderHold(bool),
}

/// OSC 133で報告されたコマンドの段階。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SemanticPrompt {
    pub kind: SemanticPromptKind,
    /// `OutputStart`で実行されるコマンド行（kittyの`cmdline_url`などはデコード済み）。無ければ空
    pub command: String,
    /// `CommandEnd`で報告された終了コード
    pub exit_code: Option<i32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SemanticPromptKind {
    PromptStart,
    InputStart,
    OutputStart,
    CommandEnd,
}

/// ビューポートの動かし方。行・プロンプトの数は上がマイナス。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scroll {
    /// 見せている履歴の先頭へ
    Top,
    /// 最新の行（アクティブエリア）へ
    Bottom,
    /// 相対行数
    Delta(isize),
    /// ビューポートの先頭を履歴座標のこの行へ
    Row(u64),
    /// OSC 133でマークされたプロンプトの1行目へ、相対プロンプト数だけ
    Prompt(isize),
}

/// 見せている履歴とビューポートの位置。行は履歴座標。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct History {
    /// 見せている行の総数（スクロールバック＋画面）
    pub total: u64,
    /// ビューポートの先頭の行
    pub offset: u64,
    /// ビューポートの行数
    pub len: u64,
}

/// [`Terminal::capture`]で取り出す範囲
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Capture {
    /// 画面に見えている範囲（アクティブエリア）だけ
    Screen,
    /// 末尾からこの行数（スクロールバックへ遡る）
    Last(u64),
    /// スクロールバックの先頭から
    All,
}

/// OSC 133でマークされたプロンプトの位置。行は履歴座標。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PromptLocation {
    /// プロンプトブロックの1行目（OSC 133のAでマークされた行）
    pub row: u64,
    /// コマンドを打った行（ブロックの最終行）。1行のプロンプトなら`row`と同じ
    pub input_row: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    Up,
    Down,
}

/// 読み込んだlibghostty-vtのビルドの情報。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BuildInfo {
    /// libghostty-vt自身の版（例: "0.1.0-dev"）。ghosttyのリリースタグとは別の番号
    pub version: String,
    /// libghostty-vtを見分ける値（`<version>+<ビルドに使ったghosttyのタグ>`）。サーバーと端末の複製を持つ
    /// クライアントはこれを突き合わせる（スナップショットの形式に互換の保証が無いため。ADR 0012）。
    /// 同じソースからのビルドならOSが違っても一致させたいので、ライブラリのファイルの中身では見分けない
    pub id: String,
    /// ReleaseFastでビルドされているか。Debugビルドはスクロール1行あたり約700µsかかり、
    /// PTYの読み取りごと止まる（docs/known-issues/libghostty-vt-debug-build-makes-scrolling-slow.md）
    pub release_fast: bool,
}

/// [`Terminal::encode_paste`]の本体。libghostty-vtは入力を書き換えるので毎回複製して渡す
fn encode_paste(text: &str, bracketed: bool) -> Vec<u8> {
    let Ok(api) = ffi::api() else {
        return text.as_bytes().to_vec();
    };
    let mut cap = text.len() + 16;
    loop {
        let mut src = text.as_bytes().to_vec();
        let mut buf = vec![0u8; cap];
        let mut written = 0usize;
        let rc = unsafe {
            (api.ghostty_paste_encode)(
                src.as_mut_ptr(),
                src.len(),
                bracketed,
                buf.as_mut_ptr(),
                buf.len(),
                &raw mut written,
            )
        };
        match rc {
            ffi::SUCCESS => {
                buf.truncate(written);
                return buf;
            }
            ffi::OUT_OF_SPACE if written > cap => cap = written,
            _ => return text.as_bytes().to_vec(),
        }
    }
}

pub fn build_info() -> Result<BuildInfo, String> {
    let api = ffi::api()?;
    let mut version = ffi::GString::NULL;
    let mut optimize: std::ffi::c_int = -1;
    unsafe {
        (api.ghostty_build_info)(ffi::BUILD_INFO_VERSION_STRING, (&raw mut version).cast());
        (api.ghostty_build_info)(ffi::BUILD_INFO_OPTIMIZE, (&raw mut optimize).cast());
    }
    let version = String::from_utf8_lossy(&unsafe { version.to_vec() }).into_owned();
    Ok(BuildInfo {
        id: format!("{version}+{}", env!("NIWATERM_GHOSTTY_REF")),
        version,
        release_fast: optimize == ffi::OPTIMIZE_RELEASE_FAST,
    })
}

/// 1セルの寸法（ピクセル）。マウス座標・画像・XTWINOPSの応答に使う。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CellSize {
    pub width: u32,
    pub height: u32,
}

/// 同期出力（DEC 2026）を始めたまま止まったプログラムに画面を固められないよう、
/// この時間を過ぎた保留は`frame`で打ち切る
const RENDER_HOLD_TIMEOUT: Duration = Duration::from_secs(1);

/// プロンプトブロックの高さの上限。これを超えて継続行が続くときは、シェルがOSC 133のC
/// （コマンド実行の開始）を出さずに出力まで継続行として記録されているとみなし、
/// コマンド行の推定をあきらめてブロックの1行目を返す
const MAX_PROMPT_BLOCK_ROWS: u64 = 8;

/// グラフェムクラスタ単位でのセル割り当て（DEC 2027）
const MODE_GRAPHEME_CLUSTER: u16 = 2027;
/// 同期出力（DEC 2026）
const MODE_SYNC_OUTPUT: u16 = 2026;

/// スナップショットへ含める書きかけのシーケンスの上限。スナップショットの復元側の既定
/// （組み込みのAPCの上限）に合わせる。Kitty graphicsの転送の途中でも書き出せるようにするため
const CONTINUATION_MAX_BYTES: usize = 65 * 1024 * 1024;

type Sink = Box<dyn FnMut(Event) + Send>;

/// コールバックの`userdata`として渡す状態。`Terminal`が持つ`Box`の中にあり、アドレスは動かない
struct Shared {
    api: &'static ffi::Api,
    sink: Sink,
    cols: u16,
    rows: u16,
    cell: CellSize,
    render: frame::Renderer,
    /// 保留が始まった時刻。保留中は`render`へ取り込んだフレームを見せ続ける
    held_since: Option<Instant>,
    /// タイトルの変化はコールバックの後でしか読めないため、`write`の最後にまとめて届ける
    title_changed: bool,
}

pub struct Terminal {
    api: &'static ffi::Api,
    raw: ffi::Terminal,
    shared: Box<Shared>,
    /// 見せるスクロールバックの行数（設定のscrollback）
    scrollback_limit: u64,
    /// 最初のマウス操作で作る
    mouse: Option<mouse::Encoder>,
    /// 最初の検索で作る
    search: Option<search::Searcher>,
    /// Kitty graphicsの配置を最初に読むときに作る
    kitty: Option<kitty::Placements>,
}

// SAFETY: libghostty-vtの端末はスレッドに紐づかない。`&mut self`を通してしか触らないので、
// 同時に2つのスレッドから使われることは無い
unsafe impl Send for Terminal {}

impl Terminal {
    /// 端末を作る。`scrollback`はスクロールバックとして見せる行数の上限。
    pub fn new(
        cols: u16,
        rows: u16,
        scrollback: u64,
        sink: impl FnMut(Event) + Send + 'static,
    ) -> Result<Self, String> {
        if cols == 0 || rows == 0 {
            return Err(format!("terminal size must be positive: {cols}x{rows}"));
        }
        let api = ffi::api()?;
        let mut raw: ffi::Terminal = std::ptr::null_mut();
        let rc = unsafe { (api.ghostty_terminal_new)(std::ptr::null(), &mut raw, cols, rows) };
        if rc != ffi::SUCCESS {
            return Err(format!("ghostty_terminal_new failed: {rc}"));
        }
        Self::wrap(api, raw, cols, rows, scrollback, Box::new(sink))
    }

    /// [`Terminal::snapshot`]で書き出した状態から端末を作る。大きさ・画面・スクロールバック・
    /// 途中のエスケープシーケンスまで書き出した時点のものになる
    pub fn restore(
        snapshot: &[u8],
        scrollback: u64,
        sink: impl FnMut(Event) + Send + 'static,
    ) -> Result<Self, String> {
        let api = ffi::api()?;
        let mut decoder: ffi::SnapshotDecoder = std::ptr::null_mut();
        let rc = unsafe {
            (api.ghostty_snapshot_decoder_new_buf)(
                std::ptr::null(),
                &mut decoder,
                snapshot.as_ptr(),
                snapshot.len(),
            )
        };
        if rc != ffi::SUCCESS {
            return Err(format!("ghostty_snapshot_decoder_new_buf failed: {rc}"));
        }
        let mut raw: ffi::Terminal = std::ptr::null_mut();
        let rc = unsafe { (api.ghostty_snapshot_decoder_decode)(decoder, &mut raw) };
        unsafe { (api.ghostty_snapshot_decoder_free)(decoder) };
        if rc != ffi::SUCCESS {
            return Err(format!("ghostty_snapshot_decoder_decode failed: {rc}"));
        }
        let size = |data| {
            let mut v: u16 = 0;
            let rc = unsafe { (api.ghostty_terminal_get)(raw, data, (&raw mut v).cast()) };
            if rc == ffi::SUCCESS { v } else { 0 }
        };
        let (cols, rows) = (size(ffi::DATA_COLS), size(ffi::DATA_ROWS));
        if cols == 0 || rows == 0 {
            unsafe { (api.ghostty_terminal_free)(raw) };
            return Err(format!("restored terminal has no size: {cols}x{rows}"));
        }
        Self::wrap(api, raw, cols, rows, scrollback, Box::new(sink))
    }

    fn wrap(
        api: &'static ffi::Api,
        raw: ffi::Terminal,
        cols: u16,
        rows: u16,
        scrollback: u64,
        sink: Sink,
    ) -> Result<Self, String> {
        let render = match frame::Renderer::new(api) {
            Ok(r) => r,
            Err(e) => {
                unsafe { (api.ghostty_terminal_free)(raw) };
                return Err(e);
            }
        };
        let mut term = Self {
            api,
            raw,
            shared: Box::new(Shared {
                api,
                sink,
                cols,
                rows,
                cell: CellSize::default(),
                render,
                held_since: None,
                title_changed: false,
            }),
            scrollback_limit: scrollback,
            mouse: None,
            search: None,
            kitty: None,
        };
        term.configure();
        Ok(term)
    }

    fn configure(&mut self) {
        let userdata: *mut Shared = &mut *self.shared;
        self.set_ptr(ffi::OPT_USERDATA, userdata.cast());
        self.set_ptr(
            ffi::OPT_WRITE_PTY,
            on_write_pty as ffi::WritePtyFn as *const c_void,
        );
        self.set_ptr(ffi::OPT_BELL, on_bell as ffi::BellFn as *const c_void);
        self.set_ptr(
            ffi::OPT_TITLE_CHANGED,
            on_title_changed as ffi::TitleChangedFn as *const c_void,
        );
        self.set_ptr(
            ffi::OPT_PWD_CHANGED,
            on_pwd_changed as ffi::PwdChangedFn as *const c_void,
        );
        self.set_ptr(ffi::OPT_SIZE, on_size as ffi::SizeFn as *const c_void);
        self.set_ptr(
            ffi::OPT_CLIPBOARD_WRITE,
            on_clipboard_write as ffi::ClipboardWriteFn as *const c_void,
        );
        self.set_ptr(
            ffi::OPT_SEMANTIC_PROMPT,
            on_semantic_prompt as ffi::SemanticPromptFn as *const c_void,
        );
        self.set_ptr(
            ffi::OPT_RENDER_HOLD,
            on_render_hold as ffi::RenderHoldFn as *const c_void,
        );

        // バイト数の上限はNULLで外し、行数だけで上限を決める。既定の10000バイトのままだと、
        // 行数をいくら大きくしても900行ほどで頭打ちになる
        // （docs/known-issues/libghostty-vt-scrollback-byte-limit.md）
        self.set_ptr(ffi::OPT_SCROLLBACK_MAX_BYTES, std::ptr::null());
        self.apply_scrollback_limit();

        // 🙇‍♂️のようなZWJ連結や❤️（異体字セレクタ付き）を1つのセルへ収める。既定はオフで、
        // オフだとコードポイントごとにセルを割り当てるため、グラフェム単位で幅を数えるTUIと
        // 桁がずれる。RIS・DECSTRで戻らないよう既定値として設定する（現在値も書き換わる）
        let mode = ffi::ModeConfig {
            mode: MODE_GRAPHEME_CLUSTER,
            value: true,
        };
        self.set_ptr(ffi::OPT_MODE_DEFAULT, (&raw const mode).cast());

        kitty::install_png_decoder(self.api);
        let limit = kitty::STORAGE_LIMIT;
        self.set_ptr(
            ffi::OPT_KITTY_IMAGE_STORAGE_LIMIT,
            (&raw const limit).cast(),
        );
        // ファイル経由の転送（t=f・t=t）を受け付ける。kitten icatなどは手元の端末と判断すると
        // こちらを優先し、読めなければ（WSLのディストロ内のパスをWindowsから開けないなど）
        // エスケープシーケンスへ直接埋め込む転送へ切り替える
        let file = true;
        self.set_ptr(ffi::OPT_KITTY_IMAGE_MEDIUM_FILE, (&raw const file).cast());
        let temp = std::env::temp_dir().to_string_lossy().into_owned();
        let temp = ffi::GString {
            ptr: temp.as_ptr(),
            len: temp.len(),
        };
        self.set_ptr(
            ffi::OPT_KITTY_IMAGE_MEDIUM_TEMP_FILE,
            (&raw const temp).cast(),
        );
    }

    /// ビューポートに掛かるKitty graphicsの配置と、`known`（呼び出し側が持っている画像の
    /// [`KittyImage::key`]）に無い画像の画素。スクロールでも位置が動くため、描画のたびに呼ぶ
    pub fn kitty_graphics(
        &mut self,
        known: &dyn Fn(u64) -> bool,
    ) -> (Vec<KittyPlacement>, Vec<KittyImage>) {
        if self.kitty.is_none() {
            match kitty::Placements::new(self.api) {
                Ok(p) => self.kitty = Some(p),
                Err(_) => return (Vec::new(), Vec::new()),
            }
        }
        let raw = self.raw;
        self.kitty
            .as_mut()
            .map_or_else(|| (Vec::new(), Vec::new()), |k| k.read(raw, known))
    }

    fn set_ptr(&mut self, option: std::ffi::c_int, value: *const c_void) {
        unsafe { (self.api.ghostty_terminal_set)(self.raw, option, value) };
    }

    fn get<T>(&self, data: std::ffi::c_int, out: &mut T) -> bool {
        let rc = unsafe { (self.api.ghostty_terminal_get)(self.raw, data, (out as *mut T).cast()) };
        rc == ffi::SUCCESS
    }

    /// 既定の色（テーマ）を変える。OSC 4・10・11・12でプログラムが上書きした色はそのまま残る。
    /// `cursor`がNoneならカーソルは文字色で描く
    pub fn set_default_colors(&mut self, colors: &DefaultColors) {
        self.set_ptr(
            ffi::OPT_COLOR_FOREGROUND,
            (&raw const colors.foreground).cast(),
        );
        self.set_ptr(
            ffi::OPT_COLOR_BACKGROUND,
            (&raw const colors.background).cast(),
        );
        match &colors.cursor {
            Some(cursor) => self.set_ptr(ffi::OPT_COLOR_CURSOR, (cursor as *const Rgb).cast()),
            None => self.set_ptr(ffi::OPT_COLOR_CURSOR, std::ptr::null()),
        }
        self.set_ptr(ffi::OPT_COLOR_PALETTE, colors.palette.as_ptr().cast());
    }

    /// PTYの出力を流し込む。
    pub fn write(&mut self, data: &[u8]) {
        if data.is_empty() {
            return;
        }
        unsafe { (self.api.ghostty_terminal_vt_write)(self.raw, data.as_ptr(), data.len()) };
        if std::mem::take(&mut self.shared.title_changed) {
            let title = self.title();
            (self.shared.sink)(Event::TitleChanged(title));
        }
    }

    /// グリッドとセルの寸法を変える。同期出力（DEC 2026）の保留も解ける。
    pub fn resize(&mut self, cols: u16, rows: u16, cell: CellSize) -> Result<(), String> {
        if cols == 0 || rows == 0 {
            return Err(format!("terminal size must be positive: {cols}x{rows}"));
        }
        let rc = unsafe {
            (self.api.ghostty_terminal_resize)(self.raw, cols, rows, cell.width, cell.height)
        };
        if rc != ffi::SUCCESS {
            return Err(format!("ghostty_terminal_resize failed: {rc}"));
        }
        let cols_changed = cols != self.shared.cols;
        self.shared.cols = cols;
        self.shared.rows = rows;
        self.shared.cell = cell;
        if cols_changed {
            self.apply_scrollback_limit();
        }
        Ok(())
    }

    pub fn size(&self) -> (u16, u16) {
        (self.shared.cols, self.shared.rows)
    }

    /// 最後に[`Terminal::resize`]で伝えたセルの寸法
    pub fn cell_size(&self) -> CellSize {
        self.shared.cell
    }

    /// RIS（`ESC c`）と同じ全リセット。
    pub fn reset(&mut self) {
        unsafe { (self.api.ghostty_terminal_reset)(self.raw) };
    }

    /// 書きかけのエスケープシーケンスを覚えておき、[`Terminal::snapshot`]へ含められるようにする。
    /// 出力を流し込む前に呼ぶ。覚えていないと、シーケンスの途中で書き出せずに失敗する
    pub fn track_continuation(&mut self) {
        let max = CONTINUATION_MAX_BYTES;
        self.set_ptr(ffi::OPT_CONTINUATION_MAX_BYTES, (&raw const max).cast());
    }

    /// 端末の状態（画面・スクロールバック・モード・書きかけのシーケンス）を丸ごと書き出す。
    /// 形式はlibghostty-vtのスナップショット（`snapshot.h`）で、版が違うと読めないことがある（ADR 0012）
    pub fn snapshot(&self) -> Result<Vec<u8>, String> {
        let mut ptr: *mut u8 = std::ptr::null_mut();
        let mut len: usize = 0;
        let rc = unsafe {
            (self.api.ghostty_snapshot_encode_alloc)(self.raw, std::ptr::null(), &mut ptr, &mut len)
        };
        if rc != ffi::SUCCESS {
            return Err(format!("ghostty_snapshot_encode_alloc failed: {rc}"));
        }
        if ptr.is_null() {
            return Ok(Vec::new());
        }
        let bytes = unsafe { std::slice::from_raw_parts(ptr, len) }.to_vec();
        unsafe { (self.api.ghostty_free)(std::ptr::null(), ptr, len) };
        Ok(bytes)
    }

    /// 描画用の画面。前回から変わった行だけを読み直す（変わった行は`Line::dirty`）。
    /// 同期出力の保留中は、保留が始まった時点の画面を返し続ける。
    pub fn frame(&mut self) -> &Frame {
        if let Some(since) = self.shared.held_since
            && since.elapsed() >= RENDER_HOLD_TIMEOUT
        {
            self.release_sync_output();
        }
        if self.shared.held_since.is_none() {
            self.shared.render.update(self.raw);
        }
        &self.shared.render.frame
    }

    /// 同期出力をこちらから解く。解かないまま止まったプログラムに画面を固められないための打ち切り用で、
    /// `Event::RenderHold(false)`は届かない
    pub fn release_sync_output(&mut self) {
        let mode = ffi::ModeConfig {
            mode: MODE_SYNC_OUTPUT,
            value: false,
        };
        self.set_ptr(ffi::OPT_MODE, (&raw const mode).cast());
        self.shared.held_since = None;
    }

    /// DECモード（`?`付きのモード）が有効か。
    pub fn dec_mode(&self, mode: u16) -> bool {
        let mut config = ffi::ModeConfig { mode, value: false };
        self.get(ffi::DATA_MODE, &mut config) && config.value
    }

    /// 貼り付ける文字列をPTYへ送るバイト列にする。ブラケットペーストモード（DEC 2004）中は
    /// 開始・終了の印で囲み、印を偽装できる制御文字を取り除く
    pub fn encode_paste(&self, text: &str) -> Vec<u8> {
        encode_paste(text, self.dec_mode(2004))
    }

    /// アプリがOSC 22で指定したマウスポインタの形（GhosttyMouseShapeの値。0がdefault、8がtext）。
    /// 指定が無ければtext
    pub fn mouse_shape(&self) -> u32 {
        let mut shape: std::ffi::c_int = 8;
        if self.get(ffi::DATA_MOUSE_SHAPE, &mut shape) {
            shape.max(0) as u32
        } else {
            8
        }
    }

    /// アプリがマウスのトラッキング（DEC 9・1000・1002・1003）を有効にしているか。
    /// 有効な間のクリック・ドラッグ・ホイールはアプリへ送り、選択やスクロールには使わない
    pub fn mouse_tracking(&self) -> bool {
        let mut on = false;
        self.get(ffi::DATA_MOUSE_TRACKING, &mut on) && on
    }

    /// マウス操作をPTYへ送るバイト列にする。今のモードで報告しない操作（ボタンを押していない
    /// 移動、同じセル内の移動など）は空を返すので、結果をそのまま書けばよい
    pub fn encode_mouse(&mut self, input: &MouseInput) -> Vec<u8> {
        if self.mouse.is_none() {
            match mouse::Encoder::new(self.api) {
                Ok(e) => self.mouse = Some(e),
                Err(_) => return Vec::new(),
            }
        }
        let raw = self.raw;
        let size = (self.shared.cols, self.shared.rows);
        let cell = self.shared.cell;
        let modes = mouse::MOUSE_MODES
            .iter()
            .enumerate()
            .filter(|(_, m)| self.dec_mode(**m))
            .fold(0u16, |acc, (i, _)| acc | (1 << i));
        let Some(encoder) = self.mouse.as_mut() else {
            return Vec::new();
        };
        encoder.encode(raw, modes, size, cell, input)
    }

    /// アクティブエリア内のカーソル位置（桁, 行）。
    pub fn cursor_position(&self) -> (u16, u16) {
        let mut x = 0u16;
        let mut y = 0u16;
        self.get(ffi::DATA_CURSOR_X, &mut x);
        self.get(ffi::DATA_CURSOR_Y, &mut y);
        (x, y)
    }

    /// OSC 0・OSC 2で設定されたタイトル。
    pub fn title(&self) -> String {
        self.read_string(ffi::DATA_TITLE)
    }

    /// OSC 7などで報告された最後のカレントディレクトリ（生の値）。
    pub fn pwd(&self) -> String {
        self.read_string(ffi::DATA_PWD)
    }

    fn read_string(&self, data: std::ffi::c_int) -> String {
        let mut s = ffi::GString::NULL;
        if !self.get(data, &mut s) {
            return String::new();
        }
        String::from_utf8_lossy(&unsafe { s.to_vec() }).into_owned()
    }

    /// 代替画面（vimなど）を表示しているか。
    pub fn alternate_screen(&self) -> bool {
        let mut screen: std::ffi::c_int = 0;
        self.get(ffi::DATA_ACTIVE_SCREEN, &mut screen) && screen != 0
    }

    // ---- スクロールバック ----

    /// スクロールバックとして見せる行数の上限
    pub fn scrollback_limit(&self) -> u64 {
        self.scrollback_limit
    }

    /// スクロールバックとして見せる行数の上限を変える。下げるとその場で古い行を捨てる。
    pub fn set_scrollback_limit(&mut self, lines: u64) {
        self.scrollback_limit = lines;
        self.apply_scrollback_limit();
    }

    /// libghostty-vtは行数の上限を超えると最古の「ページ」を丸ごと捨てるため、残る行数は
    /// 上限から最大1ページ分（数百〜数千行）減ったところまで急に落ちる。見せる行数が急に減ると
    /// 描画側のスクロール位置の追従が崩れるので、libghostty-vtには1ページ分の余裕を足した上限を
    /// 渡し、見せるのは常に直近の`scrollback_limit`行だけにする
    fn apply_scrollback_limit(&mut self) {
        let limit: usize = (self.scrollback_limit + page_rows_estimate(self.shared.cols))
            .try_into()
            .unwrap_or(usize::MAX);
        self.set_ptr(ffi::OPT_SCROLLBACK_MAX_LINES, (&raw const limit).cast());
    }

    fn scrollbar_raw(&self) -> ffi::Scrollbar {
        let mut bar = ffi::Scrollbar::default();
        if !self.get(ffi::DATA_SCROLLBAR, &mut bar) {
            let rows = u64::from(self.shared.rows);
            return ffi::Scrollbar {
                total: rows,
                offset: 0,
                len: rows,
            };
        }
        bar
    }

    /// 見せていない古い行の数。画面座標（libghostty-vtの行）から履歴座標へは、これを引く
    fn hidden_rows(&self, bar: &ffi::Scrollbar) -> u64 {
        bar.total
            .saturating_sub(bar.len)
            .saturating_sub(self.scrollback_limit)
    }

    pub fn history(&self) -> History {
        let bar = self.scrollbar_raw();
        let hidden = self.hidden_rows(&bar);
        History {
            total: bar.total - hidden,
            offset: bar.offset.saturating_sub(hidden),
            len: bar.len,
        }
    }

    /// ビューポートが最新の行に追従しているか。falseならスクロールバックを見ている。
    pub fn viewport_pinned(&self) -> bool {
        let mut active = true;
        !self.get(ffi::DATA_VIEWPORT_ACTIVE, &mut active) || active
    }

    pub fn scroll(&mut self, scroll: Scroll) {
        let hidden = self.hidden_rows(&self.scrollbar_raw());
        let (tag, value) = match scroll {
            Scroll::Top => (ffi::SCROLL_ROW, hidden as isize),
            Scroll::Bottom => (ffi::SCROLL_BOTTOM, 0),
            Scroll::Delta(0) | Scroll::Prompt(0) => return,
            Scroll::Delta(n) => (ffi::SCROLL_DELTA, n),
            Scroll::Row(row) => (
                ffi::SCROLL_ROW,
                (row.saturating_add(hidden)).min(isize::MAX as u64) as isize,
            ),
            Scroll::Prompt(n) => (ffi::SCROLL_DELTA_PROMPT, n),
        };
        self.scroll_raw(tag, value);
        // 見せていない行へ入ったら、見せている先頭へ戻す
        let bar = self.scrollbar_raw();
        let hidden = self.hidden_rows(&bar);
        if bar.offset < hidden {
            self.scroll_raw(ffi::SCROLL_ROW, hidden as isize);
        }
    }

    fn scroll_raw(&mut self, tag: std::ffi::c_int, value: isize) {
        let behavior = ffi::ScrollViewport {
            tag,
            value,
            _padding: 0,
        };
        unsafe { (self.api.ghostty_terminal_scroll_viewport)(self.raw, behavior) };
    }

    // ---- プロンプト ----

    /// OSC 133でマークされたプロンプトを、`from`（履歴座標）から`direction`へ探す。`from`自身は含めない。
    ///
    /// 複数行のプロンプト・折り返したプロンプトの2行目以降は継続行として別に記録されるので、
    /// 1つのプロンプトにつき1回だけ止まる。シェルがOSC 133を出さなければ常にNone
    pub fn find_prompt(&self, from: u64, direction: Direction) -> Option<PromptLocation> {
        let bar = self.scrollbar_raw();
        let hidden = self.hidden_rows(&bar);
        let last = bar.total.checked_sub(1)?;
        let from = from.saturating_add(hidden);
        let mut y = match direction {
            Direction::Up => from.checked_sub(1)?,
            Direction::Down => from + 1,
        };
        while y >= hidden && y <= last {
            // スクロールバックの外へ流れた行など、引けない行の先も引けないので打ち切る
            let semantic = self.row_semantic(y)?;
            if semantic == ffi::ROW_SEMANTIC_PROMPT {
                // マークが付くのはブロックの1行目（powerlevel10kならコマンドの2行上の区切り行）。
                // コマンドを打った行はブロックの最終行なので、継続行を下へ辿って行き着く
                let mut input = y;
                let mut next = y + 1;
                while next - y <= MAX_PROMPT_BLOCK_ROWS
                    && self.row_semantic(next) == Some(ffi::ROW_SEMANTIC_PROMPT_CONTINUATION)
                {
                    input = next;
                    next += 1;
                }
                if input - y >= MAX_PROMPT_BLOCK_ROWS {
                    input = y;
                }
                return Some(PromptLocation {
                    row: y - hidden,
                    input_row: input - hidden,
                });
            }
            y = match direction {
                Direction::Up => y.checked_sub(1)?,
                Direction::Down => y + 1,
            };
        }
        None
    }

    /// 画面座標の行に付いたOSC 133の印。
    fn row_semantic(&self, y: u64) -> Option<std::ffi::c_int> {
        let grid_ref = self.grid_ref(ffi::POINT_SCREEN, 0, y)?;
        let mut row: ffi::Row = 0;
        if unsafe { (self.api.ghostty_grid_ref_row)(&grid_ref, &mut row) } != ffi::SUCCESS {
            return None;
        }
        let mut semantic: std::ffi::c_int = 0;
        let rc = unsafe {
            (self.api.ghostty_row_get)(
                row,
                ffi::ROW_DATA_SEMANTIC_PROMPT,
                (&raw mut semantic).cast(),
            )
        };
        Some(if rc == ffi::SUCCESS { semantic } else { 0 })
    }

    fn grid_ref(&self, tag: std::ffi::c_int, x: u16, y: u64) -> Option<ffi::GridRef> {
        let y = u32::try_from(y).ok()?;
        let mut out = ffi::GridRef::empty();
        let rc = unsafe {
            (self.api.ghostty_terminal_grid_ref)(self.raw, ffi::Point::new(tag, x, y), &mut out)
        };
        (rc == ffi::SUCCESS).then_some(out)
    }

    // ---- テキストの取り出し ----

    /// アクティブエリア（スクロールバックを除く最新の画面）をプレーンテキストで取り出す
    /// （CLIの`tab capture`）。行末の空白と末尾の空行は落とす。
    pub fn text(&self) -> String {
        let (cols, rows) = self.size();
        self.format_range(
            ffi::POINT_ACTIVE,
            (0, 0),
            (cols - 1, u64::from(rows) - 1),
            RangeOptions::default(),
        )
        .unwrap_or_default()
    }

    /// `tab capture`の範囲で文字を取り出す。末尾から遡るので、遡って見ている間でも
    /// 「最新の出力から何行」の意味になる
    pub fn capture(&mut self, lines: Capture) -> String {
        let start = match lines {
            Capture::Screen => return self.text(),
            Capture::All => 0,
            Capture::Last(n) => self.history().total.max(1).saturating_sub(n),
        };
        let total = self.history().total.max(1);
        let (cols, _) = self.size();
        self.text_range(
            (0, start),
            (cols.saturating_sub(1), total - 1),
            RangeOptions::default(),
        )
        .unwrap_or_default()
    }

    /// `needle`の一致を、新しいものから順に履歴座標で返す。見せる範囲より古い行の一致は返さない
    pub fn search(&mut self, needle: &str, scope: SearchScope) -> Vec<SearchMatch> {
        if needle.is_empty() {
            return Vec::new();
        }
        if self.search.is_none() {
            match search::Searcher::new(self.api, self.raw) {
                Ok(s) => self.search = Some(s),
                Err(_) => return Vec::new(),
            }
        }
        let Some(searcher) = self.search.as_mut() else {
            return Vec::new();
        };
        let selections = searcher.matches(needle, scope);
        let hidden = self.hidden_rows(&self.scrollbar_raw());
        let point = |r: &ffi::GridRef| {
            let mut c = ffi::PointCoordinate { x: 0, y: 0 };
            let rc = unsafe {
                (self.api.ghostty_terminal_point_from_grid_ref)(
                    self.raw,
                    r,
                    ffi::POINT_SCREEN,
                    &mut c,
                )
            };
            (rc == ffi::SUCCESS)
                .then_some(())
                .and_then(|()| u64::from(c.y).checked_sub(hidden).map(|row| (c.x, row)))
        };
        selections
            .iter()
            .filter_map(|s| {
                Some(SearchMatch {
                    start: point(&s.start)?,
                    end: point(&s.end)?,
                })
            })
            .collect()
    }

    /// 履歴座標の位置に、内容に付いて動く印を付ける。選択範囲の端に使う
    pub fn anchor(&self, col: u16, row: u64) -> Option<Anchor> {
        let hidden = self.hidden_rows(&self.scrollbar_raw());
        let y = u32::try_from(row + hidden).ok()?;
        let mut raw: ffi::TrackedGridRef = std::ptr::null_mut();
        let point = ffi::Point::new(ffi::POINT_SCREEN, col, y);
        let rc = unsafe { (self.api.ghostty_terminal_grid_ref_track)(self.raw, point, &mut raw) };
        (rc == ffi::SUCCESS && !raw.is_null()).then_some(Anchor { api: self.api, raw })
    }

    /// 印の今の位置（履歴座標）。印の行が押し出されて消えたか、見せる範囲より古くなったらNone
    pub fn anchor_position(&self, anchor: &Anchor) -> Option<(u16, u64)> {
        let mut c = ffi::PointCoordinate { x: 0, y: 0 };
        let rc = unsafe {
            (self.api.ghostty_tracked_grid_ref_point)(anchor.raw, ffi::POINT_SCREEN, &mut c)
        };
        if rc != ffi::SUCCESS {
            return None;
        }
        let hidden = self.hidden_rows(&self.scrollbar_raw());
        u64::from(c.y).checked_sub(hidden).map(|row| (c.x, row))
    }

    /// 履歴座標の範囲（両端を含む）をプレーンテキストで取り出す。範囲が引けなければNone。
    pub fn text_range(
        &self,
        start: (u16, u64),
        end: (u16, u64),
        options: RangeOptions,
    ) -> Option<String> {
        let hidden = self.hidden_rows(&self.scrollbar_raw());
        self.format_range(
            ffi::POINT_SCREEN,
            (start.0, start.1 + hidden),
            (end.0, end.1 + hidden),
            options,
        )
    }

    fn format_range(
        &self,
        tag: std::ffi::c_int,
        start: (u16, u64),
        end: (u16, u64),
        options: RangeOptions,
    ) -> Option<String> {
        let selection = ffi::Selection {
            size: size_of::<ffi::Selection>(),
            start: self.grid_ref(tag, start.0, start.1)?,
            end: self.grid_ref(tag, end.0, end.1)?,
            rectangle: options.rectangle,
        };
        let opts = || ffi::SelectionFormatOptions {
            size: size_of::<ffi::SelectionFormatOptions>(),
            emit: ffi::FORMAT_PLAIN,
            unwrap: options.unwrap,
            trim: options.trim,
            selection: &selection,
        };
        let mut buf = vec![0u8; 4096];
        loop {
            let mut written = 0usize;
            let rc = unsafe {
                (self.api.ghostty_terminal_selection_format_buf)(
                    self.raw,
                    opts(),
                    buf.as_mut_ptr(),
                    buf.len(),
                    &mut written,
                )
            };
            match rc {
                ffi::SUCCESS => {
                    buf.truncate(written);
                    return Some(String::from_utf8_lossy(&buf).into_owned());
                }
                ffi::OUT_OF_SPACE if written > buf.len() => buf.resize(written, 0),
                _ => return None,
            }
        }
    }
}

/// [`Terminal::anchor`]で付けた印。端末より後に捨ててもよい
pub struct Anchor {
    api: &'static ffi::Api,
    raw: ffi::TrackedGridRef,
}

impl Drop for Anchor {
    fn drop(&mut self) {
        unsafe { (self.api.ghostty_tracked_grid_ref_free)(self.raw) };
    }
}

/// `Terminal::text_range`の取り出し方。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RangeOptions {
    /// 矩形で選ぶ
    pub rectangle: bool,
    /// 折り返された行を1行につなげる
    pub unwrap: bool,
    /// 行末の空白を落とす
    pub trim: bool,
}

impl Default for RangeOptions {
    fn default() -> Self {
        Self {
            rectangle: false,
            unwrap: false,
            trim: true,
        }
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        // 検索は解放するときに端末へ触るので、端末より先に捨てる
        self.search = None;
        self.kitty = None;
        // 端末を先に解放する。解放中にコールバックが呼ばれても`shared`はまだ生きている
        unsafe { (self.api.ghostty_terminal_free)(self.raw) };
        self.shared.render.free();
    }
}

/// libghostty-vtのページ1枚に入る行数の見積もり。ページは215桁×215行ぶんのセルを標準の
/// 大きさとして確保し、桁数が少なければそのぶん多くの行が入る。スタイルや合成文字が
/// 多いページは大きく確保し直されるため、2割の余裕を足す
fn page_rows_estimate(cols: u16) -> u64 {
    const STD_CELLS: u64 = 215 * 215;
    let cols = u64::from(cols.max(1));
    STD_CELLS.div_ceil(cols) * 6 / 5 + 64
}

// ---- コールバック ----
//
// どれもlibghostty-vtが`ghostty_terminal_vt_write`などの中から同期的に呼ぶ。
// `userdata`は`Terminal::configure`で渡した`Shared`。

unsafe fn shared<'a>(userdata: *mut c_void) -> &'a mut Shared {
    unsafe { &mut *userdata.cast::<Shared>() }
}

unsafe extern "C" fn on_write_pty(
    _term: ffi::Terminal,
    userdata: *mut c_void,
    data: *const u8,
    len: usize,
) {
    if data.is_null() || len == 0 {
        return;
    }
    let s = unsafe { shared(userdata) };
    let bytes = unsafe { std::slice::from_raw_parts(data, len) }.to_vec();
    (s.sink)(Event::WritePty(bytes));
}

unsafe extern "C" fn on_bell(_term: ffi::Terminal, userdata: *mut c_void) {
    (unsafe { shared(userdata) }.sink)(Event::Bell);
}

unsafe extern "C" fn on_title_changed(_term: ffi::Terminal, userdata: *mut c_void) {
    unsafe { shared(userdata) }.title_changed = true;
}

unsafe extern "C" fn on_pwd_changed(term: ffi::Terminal, userdata: *mut c_void) {
    let s = unsafe { shared(userdata) };
    let mut value = ffi::GString::NULL;
    let rc = unsafe { (s.api.ghostty_terminal_get)(term, ffi::DATA_PWD, (&raw mut value).cast()) };
    if rc != ffi::SUCCESS {
        return;
    }
    let bytes = unsafe { value.to_vec() };
    if bytes.is_empty() {
        return;
    }
    (s.sink)(Event::PwdChanged(
        String::from_utf8_lossy(&bytes).into_owned(),
    ));
}

/// XTWINOPS（CSI 14/16/18 t）へ答える。画像を表示するツールの多くはこれでセルのピクセル寸法を知る。
/// セルの寸法がまだ分からないうちは答えない
unsafe extern "C" fn on_size(
    _term: ffi::Terminal,
    userdata: *mut c_void,
    out: *mut ffi::SizeReportSize,
) -> bool {
    let s = unsafe { shared(userdata) };
    if s.cell.width == 0 || s.cell.height == 0 || out.is_null() {
        return false;
    }
    unsafe {
        *out = ffi::SizeReportSize {
            rows: s.rows,
            columns: s.cols,
            cell_width: s.cell.width,
            cell_height: s.cell.height,
        };
    }
    true
}

/// 応答せずに戻るとlibghostty-vtは書き込みの拒否として扱い、OSC 5522ではEPERMがプログラムへ返る。
/// 応答はこのコールバックの中でしかできない
unsafe extern "C" fn on_clipboard_write(
    _term: ffi::Terminal,
    userdata: *mut c_void,
    write: *const ffi::ClipboardWrite,
) {
    let s = unsafe { shared(userdata) };
    let Some(w) = (unsafe { write.as_ref() }) else {
        return;
    };
    // 0件はクリアの要求。何もしないが、拒否にはせず成功を返す
    if !w.contents.is_null() && w.contents_len > 0 {
        let contents = unsafe { std::slice::from_raw_parts(w.contents, w.contents_len) };
        let chosen = contents
            .iter()
            .find(|c| unsafe { c.mime.to_vec() } == b"text/plain")
            .unwrap_or(&contents[0]);
        let data = unsafe { chosen.data.to_vec() };
        if !data.is_empty() {
            (s.sink)(Event::ClipboardWrite(data));
        }
    }
    if let Some(reply) = w.reply {
        let answer = ffi::ClipboardWriteReply {
            size: size_of::<ffi::ClipboardWriteReply>(),
            result: ffi::CLIPBOARD_WRITE_RESULT_SUCCESS,
            remember: false,
        };
        unsafe { reply(write, &answer) };
    }
}

unsafe extern "C" fn on_semantic_prompt(
    _term: ffi::Terminal,
    userdata: *mut c_void,
    event: *const ffi::SemanticPromptEvent,
) {
    let s = unsafe { shared(userdata) };
    let Some(e) = (unsafe { event.as_ref() }) else {
        return;
    };
    // 未知の段階（将来の追加分）は無視する
    let kind = match e.kind {
        1 => SemanticPromptKind::PromptStart,
        2 => SemanticPromptKind::InputStart,
        3 => SemanticPromptKind::OutputStart,
        4 => SemanticPromptKind::CommandEnd,
        _ => return,
    };
    let command = String::from_utf8_lossy(&unsafe { e.command.to_vec() }).into_owned();
    let exit_code = e.has_exit_code.then_some(e.exit_code);
    (s.sink)(Event::SemanticPrompt(SemanticPrompt {
        kind,
        command,
        exit_code,
    }));
}

/// 保留の始まりの時点の端末は、プログラムが画面に残したい完成済みのフレームそのもの
/// （同じ書き込みの後続バイトはまだ処理されていない）なので、ここで画面を取り込んでおく。
/// 保留の終わりはプログラムの解除のほか、RIS・resizeでも届く
unsafe extern "C" fn on_render_hold(term: ffi::Terminal, userdata: *mut c_void, held: bool) {
    let s = unsafe { shared(userdata) };
    if held {
        s.render.update(term);
        s.held_since = Some(Instant::now());
    } else {
        s.held_since = None;
    }
    (s.sink)(Event::RenderHold(held));
}
