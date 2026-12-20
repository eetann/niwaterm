//! libghostty-vtのCのAPIのうち、niwatermが使うものだけを手で書き写した定義。
//!
//! 正本は`vendor/libghostty/include/ghostty/vt/`のヘッダ。libghostty-vtのAPIは未安定で、
//! 構造体の並びやenumの値が変わることがあるため、vendorを上げたらここもヘッダと突き合わせる。
//! ライブラリは実行時に読み込む（リンクしない）。足りないシンボルは起動時ではなく
//! 最初に端末を作るときに、名前付きのエラーとして分かる。

#![allow(non_camel_case_types, dead_code)]

use std::ffi::{c_int, c_void};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub type GhosttyResult = c_int;
pub const SUCCESS: GhosttyResult = 0;
pub const OUT_OF_MEMORY: GhosttyResult = -1;
pub const INVALID_VALUE: GhosttyResult = -2;
pub const OUT_OF_SPACE: GhosttyResult = -3;
pub const NO_VALUE: GhosttyResult = -4;

pub type Terminal = *mut c_void;
pub type SnapshotDecoder = *mut c_void;
pub type RenderState = *mut c_void;
pub type RowIterator = *mut c_void;
pub type RowCells = *mut c_void;
pub type Cell = u64;
pub type Row = u64;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct GString {
    pub ptr: *const u8,
    pub len: usize,
}

impl GString {
    pub const NULL: Self = Self {
        ptr: std::ptr::null(),
        len: 0,
    };

    /// # Safety
    /// `ptr`が`len`バイト読める間だけ呼ぶ（libghostty-vtの文字列はコールバック中などに限り有効）
    pub unsafe fn to_vec(self) -> Vec<u8> {
        if self.ptr.is_null() || self.len == 0 {
            return Vec::new();
        }
        unsafe { std::slice::from_raw_parts(self.ptr, self.len) }.to_vec()
    }
}

#[repr(C)]
pub struct GBuffer {
    pub ptr: *mut u8,
    pub cap: usize,
    pub len: usize,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ColorRgb {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

// ---- terminal.h: GhosttyTerminalOption ----
pub const OPT_USERDATA: c_int = 0;
pub const OPT_WRITE_PTY: c_int = 1;
pub const OPT_BELL: c_int = 2;
pub const OPT_TITLE_CHANGED: c_int = 5;
pub const OPT_SIZE: c_int = 6;
pub const OPT_COLOR_FOREGROUND: c_int = 11;
pub const OPT_COLOR_BACKGROUND: c_int = 12;
pub const OPT_COLOR_CURSOR: c_int = 13;
pub const OPT_COLOR_PALETTE: c_int = 14;
pub const OPT_PWD_CHANGED: c_int = 25;
pub const OPT_CLIPBOARD_WRITE: c_int = 26;
pub const OPT_SCROLLBACK_MAX_BYTES: c_int = 27;
pub const OPT_SCROLLBACK_MAX_LINES: c_int = 28;
pub const OPT_CONTINUATION_MAX_BYTES: c_int = 31;
pub const OPT_MODE_DEFAULT: c_int = 33;
pub const OPT_MODE: c_int = 34;
pub const OPT_RENDER_HOLD: c_int = 41;
pub const OPT_SEMANTIC_PROMPT: c_int = 42;

// ---- terminal.h: GhosttyTerminalData ----
pub const DATA_COLS: c_int = 1;
pub const DATA_ROWS: c_int = 2;
pub const DATA_CURSOR_X: c_int = 3;
pub const DATA_CURSOR_Y: c_int = 4;
pub const DATA_ACTIVE_SCREEN: c_int = 6;
pub const DATA_SCROLLBAR: c_int = 9;
pub const DATA_TITLE: c_int = 12;
pub const DATA_PWD: c_int = 13;
pub const DATA_SCROLLBACK_ROWS: c_int = 15;
pub const DATA_VIEWPORT_ACTIVE: c_int = 32;
pub const DATA_MODE: c_int = 37;

/// GhosttyTerminalScrollbar
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Scrollbar {
    pub total: u64,
    pub offset: u64,
    pub len: u64,
}

/// GhosttyTerminalScrollViewportTag
pub const SCROLL_TOP: c_int = 0;
pub const SCROLL_BOTTOM: c_int = 1;
pub const SCROLL_DELTA: c_int = 2;
pub const SCROLL_ROW: c_int = 3;
pub const SCROLL_DELTA_PROMPT: c_int = 4;

/// GhosttyTerminalScrollViewport。値はunion（delta・row・delta_promptのどれか）で、
/// どれもポインタ幅の整数なので`isize`1つで表す
#[repr(C)]
pub struct ScrollViewport {
    pub tag: c_int,
    pub value: isize,
    pub _padding: u64,
}

/// GhosttyTerminalModeConfig（GhosttyModeはuint16_t。bit15がANSIモードの印）
#[repr(C)]
pub struct ModeConfig {
    pub mode: u16,
    pub value: bool,
}

/// GhosttySizeReportSize
#[repr(C)]
pub struct SizeReportSize {
    pub rows: u16,
    pub columns: u16,
    pub cell_width: u32,
    pub cell_height: u32,
}

/// GhosttyClipboardContent
#[repr(C)]
pub struct ClipboardContent {
    pub mime: GString,
    pub data: GString,
}

/// GhosttyClipboardWriteReply
#[repr(C)]
pub struct ClipboardWriteReply {
    pub size: usize,
    pub result: c_int,
    pub remember: bool,
}

pub const CLIPBOARD_WRITE_RESULT_SUCCESS: c_int = 0;

/// GhosttyClipboardWrite
#[repr(C)]
pub struct ClipboardWrite {
    pub size: usize,
    pub location: c_int,
    pub contents: *const ClipboardContent,
    pub contents_len: usize,
    pub name: GString,
    pub granted: bool,
    pub can_remember: bool,
    pub ctx: *const c_void,
    pub reply: Option<unsafe extern "C" fn(*const ClipboardWrite, *const ClipboardWriteReply)>,
}

/// GhosttyTerminalSemanticPrompt
#[repr(C)]
pub struct SemanticPromptEvent {
    pub size: usize,
    pub kind: c_int,
    pub prompt_kind: c_int,
    pub has_exit_code: bool,
    pub exit_code: i32,
    pub command: GString,
    pub error: GString,
}

pub type BellFn = unsafe extern "C" fn(Terminal, *mut c_void);
pub type TitleChangedFn = unsafe extern "C" fn(Terminal, *mut c_void);
pub type PwdChangedFn = unsafe extern "C" fn(Terminal, *mut c_void);
pub type WritePtyFn = unsafe extern "C" fn(Terminal, *mut c_void, *const u8, usize);
pub type SizeFn = unsafe extern "C" fn(Terminal, *mut c_void, *mut SizeReportSize) -> bool;
pub type ClipboardWriteFn = unsafe extern "C" fn(Terminal, *mut c_void, *const ClipboardWrite);
pub type SemanticPromptFn = unsafe extern "C" fn(Terminal, *mut c_void, *const SemanticPromptEvent);
pub type RenderHoldFn = unsafe extern "C" fn(Terminal, *mut c_void, bool);

// ---- point.h / grid_ref.h / selection.h ----
pub const POINT_ACTIVE: c_int = 0;
pub const POINT_VIEWPORT: c_int = 1;
pub const POINT_SCREEN: c_int = 2;

/// GhosttyPointCoordinate
#[repr(C)]
#[derive(Clone, Copy)]
pub struct PointCoordinate {
    pub x: u16,
    pub y: u32,
}

/// GhosttyPointValue
#[repr(C)]
#[derive(Clone, Copy)]
pub union PointValue {
    pub coordinate: PointCoordinate,
    pub _padding: [u64; 2],
}

/// GhosttyPoint
#[repr(C)]
#[derive(Clone, Copy)]
pub struct Point {
    pub tag: c_int,
    pub value: PointValue,
}

impl Point {
    pub fn new(tag: c_int, x: u16, y: u32) -> Self {
        let mut value = PointValue { _padding: [0; 2] };
        value.coordinate = PointCoordinate { x, y };
        Self { tag, value }
    }
}

/// GhosttyGridRef
#[repr(C)]
#[derive(Clone, Copy)]
pub struct GridRef {
    pub size: usize,
    pub node: *mut c_void,
    pub x: u16,
    pub y: u16,
}

impl GridRef {
    pub fn empty() -> Self {
        Self {
            size: size_of::<Self>(),
            node: std::ptr::null_mut(),
            x: 0,
            y: 0,
        }
    }
}

/// GhosttySelection
#[repr(C)]
pub struct Selection {
    pub size: usize,
    pub start: GridRef,
    pub end: GridRef,
    pub rectangle: bool,
}

/// GhosttyFormatterFormat
pub const FORMAT_PLAIN: c_int = 0;

/// GhosttyTerminalSelectionFormatOptions
#[repr(C)]
pub struct SelectionFormatOptions {
    pub size: usize,
    pub emit: c_int,
    pub unwrap: bool,
    pub trim: bool,
    pub selection: *const Selection,
}

// ---- screen.h ----
pub const CELL_DATA_WIDE: c_int = 3;
pub const CELL_DATA_HAS_HYPERLINK: c_int = 7;

pub const CELL_WIDE_NARROW: c_int = 0;
pub const CELL_WIDE_WIDE: c_int = 1;
pub const CELL_WIDE_SPACER_TAIL: c_int = 2;
pub const CELL_WIDE_SPACER_HEAD: c_int = 3;

pub const ROW_DATA_SEMANTIC_PROMPT: c_int = 6;
pub const ROW_SEMANTIC_PROMPT: c_int = 1;
pub const ROW_SEMANTIC_PROMPT_CONTINUATION: c_int = 2;

// ---- style.h ----
pub const STYLE_COLOR_NONE: c_int = 0;
pub const STYLE_COLOR_PALETTE: c_int = 1;
pub const STYLE_COLOR_RGB: c_int = 2;

/// GhosttyStyleColor。値はunion（パレット番号かRGB）で、先頭のバイトから詰まっている
#[repr(C)]
#[derive(Clone, Copy)]
pub struct StyleColor {
    pub tag: c_int,
    pub value: u64,
}

/// GhosttyStyle
#[repr(C)]
#[derive(Clone, Copy)]
pub struct Style {
    pub size: usize,
    pub fg_color: StyleColor,
    pub bg_color: StyleColor,
    pub underline_color: StyleColor,
    pub bold: bool,
    pub italic: bool,
    pub faint: bool,
    pub blink: bool,
    pub inverse: bool,
    pub invisible: bool,
    pub strikethrough: bool,
    pub overline: bool,
    pub underline: c_int,
}

impl Style {
    pub fn empty() -> Self {
        let none = StyleColor {
            tag: STYLE_COLOR_NONE,
            value: 0,
        };
        Self {
            size: size_of::<Self>(),
            fg_color: none,
            bg_color: none,
            underline_color: none,
            bold: false,
            italic: false,
            faint: false,
            blink: false,
            inverse: false,
            invisible: false,
            strikethrough: false,
            overline: false,
            underline: 0,
        }
    }
}

// ---- build_info.h ----
pub const BUILD_INFO_OPTIMIZE: c_int = 4;
pub const BUILD_INFO_VERSION_STRING: c_int = 5;
pub const OPTIMIZE_RELEASE_FAST: c_int = 3;

// ---- render.h ----
pub const RS_DATA_ROWS: c_int = 2;
pub const RS_DATA_DIRTY: c_int = 3;
pub const RS_DATA_ROW_ITERATOR: c_int = 4;
pub const RS_DATA_CURSOR: c_int = 18;
pub const RS_DATA_COLORS: c_int = 19;

pub const RS_DIRTY_FALSE: c_int = 0;
pub const RS_DIRTY_PARTIAL: c_int = 1;
pub const RS_DIRTY_FULL: c_int = 2;

pub const RS_ROW_DATA_DIRTY: c_int = 1;
pub const RS_ROW_DATA_CELLS: c_int = 3;

pub const RS_CELLS_DATA_RAW: c_int = 1;
pub const RS_CELLS_DATA_STYLE: c_int = 2;
pub const RS_CELLS_DATA_BG_COLOR: c_int = 5;
pub const RS_CELLS_DATA_FG_COLOR: c_int = 6;
pub const RS_CELLS_DATA_HAS_STYLING: c_int = 8;
pub const RS_CELLS_DATA_GRAPHEMES_UTF8: c_int = 9;

/// GhosttyRenderStateCursor
#[repr(C)]
pub struct RenderCursor {
    pub size: usize,
    pub viewport_has_value: bool,
    pub viewport_x: u16,
    pub viewport_y: u16,
    pub wide_tail: bool,
    pub visible: bool,
    pub blinking: bool,
    pub password_input: bool,
    pub visual_style: c_int,
}

/// GhosttyRenderStateColors
#[repr(C)]
pub struct RenderColors {
    pub size: usize,
    pub background: ColorRgb,
    pub foreground: ColorRgb,
    pub cursor: ColorRgb,
    pub cursor_has_value: bool,
    pub palette: [ColorRgb; 256],
}

// Kitty graphics（kitty_graphics.h・sys.h）
pub type KittyGraphics = *mut c_void;
pub type KittyImage = *mut c_void;
pub type KittyPlacementIterator = *mut c_void;
pub const OPT_KITTY_IMAGE_STORAGE_LIMIT: c_int = 15;
pub const OPT_KITTY_IMAGE_MEDIUM_FILE: c_int = 16;
pub const OPT_KITTY_IMAGE_MEDIUM_TEMP_FILE: c_int = 17;
pub const DATA_KITTY_GRAPHICS: c_int = 30;
pub const KITTY_DATA_PLACEMENT_ITERATOR: c_int = 1;
pub const KITTY_DATA_GENERATION: c_int = 2;
pub const KITTY_PLACEMENT_IMAGE_ID: c_int = 1;
pub const KITTY_PLACEMENT_X_OFFSET: c_int = 4;
pub const KITTY_PLACEMENT_Y_OFFSET: c_int = 5;
pub const KITTY_PLACEMENT_Z: c_int = 12;
pub const KITTY_IMAGE_WIDTH: c_int = 3;
pub const KITTY_IMAGE_HEIGHT: c_int = 4;
pub const KITTY_IMAGE_FORMAT: c_int = 5;
pub const KITTY_IMAGE_DATA_PTR: c_int = 7;
pub const KITTY_IMAGE_DATA_LEN: c_int = 8;
pub const KITTY_IMAGE_GENERATION: c_int = 9;
pub const KITTY_FORMAT_RGB: u32 = 0;
pub const KITTY_FORMAT_RGBA: u32 = 1;
pub const KITTY_FORMAT_GRAY_ALPHA: u32 = 3;
pub const KITTY_FORMAT_GRAY: u32 = 4;
pub const SYS_OPT_DECODE_PNG: c_int = 1;

/// GhosttyKittyGraphicsPlacementRenderInfo
#[repr(C)]
#[derive(Default)]
pub struct KittyRenderInfo {
    pub size: usize,
    pub pixel_width: u32,
    pub pixel_height: u32,
    pub grid_cols: u32,
    pub grid_rows: u32,
    pub viewport_col: i32,
    pub viewport_row: i32,
    pub viewport_visible: bool,
    pub source_x: u32,
    pub source_y: u32,
    pub source_width: u32,
    pub source_height: u32,
}

/// GhosttySysImage
#[repr(C)]
pub struct SysImage {
    pub width: u32,
    pub height: u32,
    pub data: *mut u8,
    pub data_len: usize,
}

pub type DecodePngFn =
    unsafe extern "C" fn(*mut c_void, *const c_void, *const u8, usize, *mut SysImage) -> bool;

// 文字列検索（search.h）
pub type Search = *mut c_void;
pub const SEARCH_OPT_NEEDLE: c_int = 0;
pub const SEARCH_DATA_MATCHES: c_int = 5;
pub const SEARCH_DATA_VIEWPORT_MATCHES: c_int = 6;

/// GhosttySelectionBuffer
#[repr(C)]
pub struct SelectionBuffer {
    pub ptr: *mut Selection,
    pub cap: usize,
    pub len: usize,
}

/// GhosttyTrackedGridRef。端末の内容が押し出されても同じセルを指し続ける位置
pub type TrackedGridRef = *mut c_void;

// マウス（mouse/encoder.h・mouse/event.h）
pub type MouseEncoder = *mut c_void;
pub type MouseEvent = *mut c_void;
pub const MOUSE_OPT_SIZE: c_int = 2;
pub const MOUSE_OPT_ANY_BUTTON_PRESSED: c_int = 3;
pub const MOUSE_OPT_TRACK_LAST_CELL: c_int = 4;
pub const DATA_MOUSE_TRACKING: c_int = 11;
pub const DATA_MOUSE_SHAPE: c_int = 41;
pub const MODS_SHIFT: u16 = 1 << 0;
pub const MODS_CTRL: u16 = 1 << 1;
pub const MODS_ALT: u16 = 1 << 2;
pub const MODS_SUPER: u16 = 1 << 3;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct MousePosition {
    pub x: f32,
    pub y: f32,
}

#[repr(C)]
pub struct MouseEncoderSize {
    pub size: usize,
    pub screen_width: u32,
    pub screen_height: u32,
    pub cell_width: u32,
    pub cell_height: u32,
    pub padding_top: u32,
    pub padding_bottom: u32,
    pub padding_right: u32,
    pub padding_left: u32,
}

/// 使う関数の一覧から、関数ポインタを並べた`Api`と、それを読み込む処理を作る
macro_rules! api {
    ($(fn $name:ident($($arg:ty),* $(,)?) $(-> $ret:ty)?;)*) => {
        pub struct Api {
            $(pub $name: unsafe extern "C" fn($($arg),*) $(-> $ret)?,)*
        }

        impl Api {
            fn load(lib: &Library) -> Result<Self, String> {
                Ok(Self {
                    $($name: {
                        let sym = lib.symbol(concat!(stringify!($name), "\0"))?;
                        // SAFETY: 型はヘッダの宣言を書き写したもの
                        unsafe {
                            std::mem::transmute::<*mut c_void, unsafe extern "C" fn($($arg),*) $(-> $ret)?>(sym)
                        }
                    },)*
                })
            }
        }
    };
}

api! {
    fn ghostty_build_info(c_int, *mut c_void) -> GhosttyResult;
    fn ghostty_paste_encode(*mut u8, usize, bool, *mut u8, usize, *mut usize) -> GhosttyResult;
    fn ghostty_sys_set(c_int, *const c_void) -> GhosttyResult;
    fn ghostty_alloc(*const c_void, usize) -> *mut u8;
    fn ghostty_kitty_graphics_get(KittyGraphics, c_int, *mut c_void) -> GhosttyResult;
    fn ghostty_kitty_graphics_image(KittyGraphics, u32) -> KittyImage;
    fn ghostty_kitty_graphics_image_get(KittyImage, c_int, *mut c_void) -> GhosttyResult;
    fn ghostty_kitty_graphics_placement_iterator_new(*const c_void, *mut KittyPlacementIterator) -> GhosttyResult;
    fn ghostty_kitty_graphics_placement_iterator_free(KittyPlacementIterator);
    fn ghostty_kitty_graphics_placement_next(KittyPlacementIterator) -> bool;
    fn ghostty_kitty_graphics_placement_get(KittyPlacementIterator, c_int, *mut c_void) -> GhosttyResult;
    fn ghostty_kitty_graphics_placement_render_info(KittyPlacementIterator, KittyImage, Terminal, *mut KittyRenderInfo) -> GhosttyResult;
    fn ghostty_search_new(*const c_void, *mut Search, Terminal) -> GhosttyResult;
    fn ghostty_search_free(Search);
    fn ghostty_search_feed(Search) -> GhosttyResult;
    fn ghostty_search_run(Search) -> GhosttyResult;
    fn ghostty_search_set(Search, c_int, *const c_void) -> GhosttyResult;
    fn ghostty_search_get(Search, c_int, *mut c_void) -> GhosttyResult;
    fn ghostty_terminal_point_from_grid_ref(Terminal, *const GridRef, c_int, *mut PointCoordinate) -> GhosttyResult;
    fn ghostty_terminal_grid_ref_track(Terminal, Point, *mut TrackedGridRef) -> GhosttyResult;
    fn ghostty_tracked_grid_ref_free(TrackedGridRef);
    fn ghostty_tracked_grid_ref_point(TrackedGridRef, c_int, *mut PointCoordinate) -> GhosttyResult;
    fn ghostty_mouse_encoder_new(*const c_void, *mut MouseEncoder) -> GhosttyResult;
    fn ghostty_mouse_encoder_free(MouseEncoder);
    fn ghostty_mouse_encoder_setopt(MouseEncoder, c_int, *const c_void);
    fn ghostty_mouse_encoder_setopt_from_terminal(MouseEncoder, Terminal);
    fn ghostty_mouse_encoder_encode(MouseEncoder, MouseEvent, *mut u8, usize, *mut usize) -> GhosttyResult;
    fn ghostty_mouse_event_new(*const c_void, *mut MouseEvent) -> GhosttyResult;
    fn ghostty_mouse_event_free(MouseEvent);
    fn ghostty_mouse_event_set_action(MouseEvent, c_int);
    fn ghostty_mouse_event_set_button(MouseEvent, c_int);
    fn ghostty_mouse_event_clear_button(MouseEvent);
    fn ghostty_mouse_event_set_mods(MouseEvent, u16);
    fn ghostty_mouse_event_set_position(MouseEvent, MousePosition);
    fn ghostty_free(*const c_void, *mut u8, usize);
    fn ghostty_snapshot_encode_alloc(Terminal, *const c_void, *mut *mut u8, *mut usize) -> GhosttyResult;
    fn ghostty_snapshot_decoder_new_buf(*const c_void, *mut SnapshotDecoder, *const u8, usize) -> GhosttyResult;
    fn ghostty_snapshot_decoder_free(SnapshotDecoder);
    fn ghostty_snapshot_decoder_decode(SnapshotDecoder, *mut Terminal) -> GhosttyResult;
    fn ghostty_terminal_new(*const c_void, *mut Terminal, u16, u16) -> GhosttyResult;
    fn ghostty_terminal_free(Terminal);
    fn ghostty_terminal_reset(Terminal);
    fn ghostty_terminal_resize(Terminal, u16, u16, u32, u32) -> GhosttyResult;
    fn ghostty_terminal_set(Terminal, c_int, *const c_void) -> GhosttyResult;
    fn ghostty_terminal_get(Terminal, c_int, *mut c_void) -> GhosttyResult;
    fn ghostty_terminal_vt_write(Terminal, *const u8, usize);
    fn ghostty_terminal_scroll_viewport(Terminal, ScrollViewport);
    fn ghostty_terminal_grid_ref(Terminal, Point, *mut GridRef) -> GhosttyResult;
    fn ghostty_grid_ref_row(*const GridRef, *mut Row) -> GhosttyResult;
    fn ghostty_grid_ref_hyperlink_uri(*const GridRef, *mut u8, usize, *mut usize) -> GhosttyResult;
    fn ghostty_row_get(Row, c_int, *mut c_void) -> GhosttyResult;
    fn ghostty_cell_get(Cell, c_int, *mut c_void) -> GhosttyResult;
    fn ghostty_terminal_selection_format_buf(
        Terminal,
        SelectionFormatOptions,
        *mut u8,
        usize,
        *mut usize,
    ) -> GhosttyResult;
    fn ghostty_render_state_new(*const c_void, *mut RenderState) -> GhosttyResult;
    fn ghostty_render_state_free(RenderState);
    fn ghostty_render_state_update(RenderState, Terminal) -> GhosttyResult;
    fn ghostty_render_state_clean(RenderState) -> GhosttyResult;
    fn ghostty_render_state_get(RenderState, c_int, *mut c_void) -> GhosttyResult;
    fn ghostty_render_state_row_iterator_new(*const c_void, *mut RowIterator) -> GhosttyResult;
    fn ghostty_render_state_row_iterator_free(RowIterator);
    fn ghostty_render_state_row_iterator_next(RowIterator) -> bool;
    fn ghostty_render_state_row_get(RowIterator, c_int, *mut c_void) -> GhosttyResult;
    fn ghostty_render_state_row_cells_new(*const c_void, *mut RowCells) -> GhosttyResult;
    fn ghostty_render_state_row_cells_free(RowCells);
    fn ghostty_render_state_row_cells_next(RowCells) -> bool;
    fn ghostty_render_state_row_cells_get(RowCells, c_int, *mut c_void) -> GhosttyResult;
}

/// 読み込んだ共有ライブラリ。プロセスが終わるまで解放しない
struct Library(*mut c_void);

#[cfg(windows)]
impl Library {
    fn open(path: &Path) -> Result<Self, String> {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::System::LibraryLoader::LoadLibraryW;
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let module = unsafe { LoadLibraryW(wide.as_ptr()) };
        if module.is_null() {
            return Err(format!(
                "LoadLibrary({}) failed: {}",
                path.display(),
                std::io::Error::last_os_error()
            ));
        }
        Ok(Self(module))
    }

    fn symbol(&self, name: &str) -> Result<*mut c_void, String> {
        use windows_sys::Win32::System::LibraryLoader::GetProcAddress;
        unsafe { GetProcAddress(self.0, name.as_ptr()) }
            .map(|f| f as *mut c_void)
            .ok_or_else(|| format!("libghostty-vt lacks {}", name.trim_end_matches('\0')))
    }
}

#[cfg(unix)]
impl Library {
    fn open(path: &Path) -> Result<Self, String> {
        use std::os::unix::ffi::OsStrExt;
        let mut cpath = path.as_os_str().as_bytes().to_vec();
        cpath.push(0);
        let handle = unsafe { libc::dlopen(cpath.as_ptr().cast(), libc::RTLD_NOW) };
        if handle.is_null() {
            let err = unsafe { std::ffi::CStr::from_ptr(libc::dlerror()) };
            return Err(format!(
                "dlopen({}) failed: {}",
                path.display(),
                err.to_string_lossy()
            ));
        }
        Ok(Self(handle))
    }

    fn symbol(&self, name: &str) -> Result<*mut c_void, String> {
        let sym = unsafe { libc::dlsym(self.0, name.as_ptr().cast()) };
        if sym.is_null() {
            return Err(format!(
                "libghostty-vt lacks {}",
                name.trim_end_matches('\0')
            ));
        }
        Ok(sym)
    }
}

#[cfg(windows)]
const LIB_NAME: &str = "ghostty-vt.dll";
#[cfg(target_os = "macos")]
const LIB_NAME: &str = "libghostty-vt.dylib";
#[cfg(all(unix, not(target_os = "macos")))]
const LIB_NAME: &str = "libghostty-vt.so";

/// libghostty-vtを探す場所。パッケージ版は実行ファイルの隣（macOSは.appのFrameworks）に置く。
/// 開発中（`nsh run`・`cargo test`）は`mise run build:vendor:*`がビルドするvendor/を見る
fn candidates() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
    {
        #[cfg(target_os = "macos")]
        dirs.push(dir.join("../Frameworks"));
        dirs.push(dir);
    }
    #[cfg(debug_assertions)]
    {
        let vendor = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../vendor/libghostty");
        // zigはWindowsだけDLL本体をbin/へ出す（lib/にはリンク用のインポートライブラリが入る）
        dirs.push(vendor.join(if cfg!(windows) { "bin" } else { "lib" }));
    }
    dirs.into_iter().map(|dir| dir.join(LIB_NAME)).collect()
}

fn load() -> Result<Api, String> {
    let path = candidates()
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| {
            format!(
                "{LIB_NAME} not found. Build libghostty-vt with `mise run build:vendor:win` or `build:vendor:mac`"
            )
        })?;
    let _ = FINGERPRINT.set(fingerprint_of(&path));
    let lib = Library::open(&path)?;
    Api::load(&lib)
}

/// 読み込んだlibghostty-vtのファイルの中身のハッシュ（FNV-1a、16進16桁）。読めなければ"unknown"
static FINGERPRINT: OnceLock<String> = OnceLock::new();

fn fingerprint_of(path: &Path) -> String {
    let Ok(bytes) = std::fs::read(path) else {
        return "unknown".into();
    };
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// 読み込んだlibghostty-vtを見分ける値。libghostty-vtの版の文字列はghosttyのタグやコミットが違っても
/// 同じになるので、スナップショットの互換を確かめるにはファイルの中身で見分ける
pub fn fingerprint() -> Option<&'static str> {
    api().ok()?;
    FINGERPRINT.get().map(String::as_str)
}

/// libghostty-vtの関数表。初回の呼び出しで読み込み、以降は同じものを返す
pub fn api() -> Result<&'static Api, String> {
    static API: OnceLock<Result<Api, String>> = OnceLock::new();
    API.get_or_init(load).as_ref().map_err(Clone::clone)
}
