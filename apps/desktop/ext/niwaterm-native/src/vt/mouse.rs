//! マウス操作を、アプリが有効にしたトラッキングモード（DEC 1000〜1016）に合わせたシーケンスへ変換する。

use super::{CellSize, ffi};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MouseAction {
    Press,
    Release,
    Motion,
}

/// ホイールはX11の割り当てに合わせてボタン4〜7として送る
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MouseButton {
    Left,
    Right,
    Middle,
    WheelUp,
    WheelDown,
    WheelLeft,
    WheelRight,
}

impl MouseButton {
    fn raw(self) -> std::ffi::c_int {
        match self {
            Self::Left => 1,
            Self::Right => 2,
            Self::Middle => 3,
            Self::WheelUp => 4,
            Self::WheelDown => 5,
            Self::WheelLeft => 6,
            Self::WheelRight => 7,
        }
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Mods {
    pub shift: bool,
    pub ctrl: bool,
    pub alt: bool,
    pub super_: bool,
}

impl Mods {
    pub(super) fn raw(self) -> u16 {
        let mut m = 0;
        if self.shift {
            m |= ffi::MODS_SHIFT;
        }
        if self.ctrl {
            m |= ffi::MODS_CTRL;
        }
        if self.alt {
            m |= ffi::MODS_ALT;
        }
        if self.super_ {
            m |= ffi::MODS_SUPER;
        }
        m
    }
}

/// マウス操作1回ぶん。位置はグリッドの左上からのセル単位（小数）で、`col`が1.5なら2桁目の中央
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MouseInput {
    pub action: MouseAction,
    /// 押されていないときの移動は`None`
    pub button: Option<MouseButton>,
    pub mods: Mods,
    pub col: f32,
    pub row: f32,
    /// いずれかのボタンが押されたままか。ボタン押下中の移動だけを送るモード（1002）が使う
    pub any_button_pressed: bool,
}

pub(super) struct Encoder {
    api: &'static ffi::Api,
    raw: ffi::MouseEncoder,
    event: ffi::MouseEvent,
    /// 反映済みのモード・サイズ。setoptは呼ぶたびに同じセル内の移動を間引く状態を捨てるため、
    /// 変わったときだけ呼ぶ
    modes: Option<u16>,
    size: Option<(u16, u16, CellSize)>,
}

/// エンコーダが見るモード。`encode`へはこの並びのビット列で渡す。`ghostty_mouse_encoder_setopt_from_terminal`はこれらから決まる
pub(super) const MOUSE_MODES: [u16; 8] = [9, 1000, 1002, 1003, 1005, 1006, 1015, 1016];

impl Encoder {
    pub(super) fn new(api: &'static ffi::Api) -> Result<Self, String> {
        let mut raw: ffi::MouseEncoder = std::ptr::null_mut();
        let rc = unsafe { (api.ghostty_mouse_encoder_new)(std::ptr::null(), &mut raw) };
        if rc != ffi::SUCCESS {
            return Err(format!("ghostty_mouse_encoder_new failed: {rc}"));
        }
        let mut event: ffi::MouseEvent = std::ptr::null_mut();
        let rc = unsafe { (api.ghostty_mouse_event_new)(std::ptr::null(), &mut event) };
        if rc != ffi::SUCCESS {
            unsafe { (api.ghostty_mouse_encoder_free)(raw) };
            return Err(format!("ghostty_mouse_event_new failed: {rc}"));
        }
        let track = true;
        unsafe {
            (api.ghostty_mouse_encoder_setopt)(
                raw,
                ffi::MOUSE_OPT_TRACK_LAST_CELL,
                (&raw const track).cast(),
            )
        };
        Ok(Self {
            api,
            raw,
            event,
            modes: None,
            size: None,
        })
    }

    pub(super) fn encode(
        &mut self,
        term: ffi::Terminal,
        modes: u16,
        (cols, rows): (u16, u16),
        cell: CellSize,
        input: &MouseInput,
    ) -> Vec<u8> {
        let api = self.api;
        if self.modes != Some(modes) {
            self.modes = Some(modes);
            unsafe { (api.ghostty_mouse_encoder_setopt_from_terminal)(self.raw, term) };
        }
        // セルの実寸が分からないうちも座標は変換できるよう、仮の大きさで組む
        let cell = CellSize {
            width: cell.width.max(1),
            height: cell.height.max(1),
        };
        if self.size != Some((cols, rows, cell)) {
            self.size = Some((cols, rows, cell));
            let size = ffi::MouseEncoderSize {
                size: size_of::<ffi::MouseEncoderSize>(),
                screen_width: u32::from(cols) * cell.width,
                screen_height: u32::from(rows) * cell.height,
                cell_width: cell.width,
                cell_height: cell.height,
                padding_top: 0,
                padding_bottom: 0,
                padding_right: 0,
                padding_left: 0,
            };
            unsafe {
                (api.ghostty_mouse_encoder_setopt)(
                    self.raw,
                    ffi::MOUSE_OPT_SIZE,
                    (&raw const size).cast(),
                )
            };
        }
        let pressed = input.any_button_pressed;
        let action = match input.action {
            MouseAction::Press => 0,
            MouseAction::Release => 1,
            MouseAction::Motion => 2,
        };
        let position = ffi::MousePosition {
            x: input.col.max(0.0) * cell.width as f32,
            y: input.row.max(0.0) * cell.height as f32,
        };
        unsafe {
            (api.ghostty_mouse_encoder_setopt)(
                self.raw,
                ffi::MOUSE_OPT_ANY_BUTTON_PRESSED,
                (&raw const pressed).cast(),
            );
            (api.ghostty_mouse_event_set_action)(self.event, action);
            match input.button {
                Some(b) => (api.ghostty_mouse_event_set_button)(self.event, b.raw()),
                None => (api.ghostty_mouse_event_clear_button)(self.event),
            }
            (api.ghostty_mouse_event_set_mods)(self.event, input.mods.raw());
            (api.ghostty_mouse_event_set_position)(self.event, position);
        }
        let mut buf = vec![0u8; 32];
        loop {
            let mut written = 0usize;
            let rc = unsafe {
                (api.ghostty_mouse_encoder_encode)(
                    self.raw,
                    self.event,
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
                ffi::OUT_OF_SPACE if written > buf.len() => buf.resize(written, 0),
                _ => return Vec::new(),
            }
        }
    }
}

impl Drop for Encoder {
    fn drop(&mut self) {
        unsafe {
            (self.api.ghostty_mouse_event_free)(self.event);
            (self.api.ghostty_mouse_encoder_free)(self.raw);
        }
    }
}
