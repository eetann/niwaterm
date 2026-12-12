//! Kitty graphics protocol。画像の解釈と保持はlibghostty-vtが行い、ここでは配置と画素を読み出す。

use std::ffi::c_void;

use super::ffi;

/// 画像保存の上限（バイト）。0だと画像を一切受け付けない
pub(super) const STORAGE_LIMIT: u64 = 64 * 1024 * 1024;

/// ビューポートに掛かる画像の配置1つ。位置はビューポートのセル（画面の上や左にはみ出すと負）、
/// 大きさ・オフセット・切り出しは画素
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KittyPlacement {
    /// 画像の識別子。画像の中身が変わると変わる（[`KittyImage::key`]と対応）
    pub image: u64,
    pub col: i32,
    pub row: i32,
    pub x_offset: u32,
    pub y_offset: u32,
    pub width: u32,
    pub height: u32,
    /// 画像のうち描く部分（x, y, 幅, 高さ）
    pub source: (u32, u32, u32, u32),
    /// 文字との重なり順。負なら文字の下に描く
    pub z: i32,
}

/// 画像の画素（8bitのRGBA、左上から行ごと）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KittyImage {
    pub key: u64,
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// 配置を順にたどるための入れ物。端末1つにつき1つを使い回す
pub(super) struct Placements {
    api: &'static ffi::Api,
    raw: ffi::KittyPlacementIterator,
}

impl Placements {
    pub(super) fn new(api: &'static ffi::Api) -> Result<Self, String> {
        let mut raw: ffi::KittyPlacementIterator = std::ptr::null_mut();
        let rc = unsafe {
            (api.ghostty_kitty_graphics_placement_iterator_new)(std::ptr::null(), &mut raw)
        };
        if rc != ffi::SUCCESS {
            return Err(format!(
                "ghostty_kitty_graphics_placement_iterator_new failed: {rc}"
            ));
        }
        Ok(Self { api, raw })
    }

    /// ビューポートに掛かる配置と、`known`に無い画像の画素を読み出す
    pub(super) fn read(
        &mut self,
        term: ffi::Terminal,
        known: &dyn Fn(u64) -> bool,
    ) -> (Vec<KittyPlacement>, Vec<KittyImage>) {
        let api = self.api;
        let mut graphics: ffi::KittyGraphics = std::ptr::null_mut();
        let rc = unsafe {
            (api.ghostty_terminal_get)(term, ffi::DATA_KITTY_GRAPHICS, (&raw mut graphics).cast())
        };
        if rc != ffi::SUCCESS || graphics.is_null() {
            return (Vec::new(), Vec::new());
        }
        // 一度も画像を受け取っていない端末（大半）はここで打ち切る
        let mut generation = 0u64;
        unsafe {
            (api.ghostty_kitty_graphics_get)(
                graphics,
                ffi::KITTY_DATA_GENERATION,
                (&raw mut generation).cast(),
            )
        };
        if generation == 0 {
            return (Vec::new(), Vec::new());
        }
        let mut iter = self.raw;
        unsafe {
            (api.ghostty_kitty_graphics_get)(
                graphics,
                ffi::KITTY_DATA_PLACEMENT_ITERATOR,
                (&raw mut iter).cast(),
            )
        };
        let placement_u32 = |data| {
            let mut v = 0u32;
            unsafe { (api.ghostty_kitty_graphics_placement_get)(iter, data, (&raw mut v).cast()) };
            v
        };
        let mut placements = Vec::new();
        let mut images: Vec<KittyImage> = Vec::new();
        while unsafe { (api.ghostty_kitty_graphics_placement_next)(iter) } {
            let image = unsafe {
                (api.ghostty_kitty_graphics_image)(
                    graphics,
                    placement_u32(ffi::KITTY_PLACEMENT_IMAGE_ID),
                )
            };
            if image.is_null() {
                continue;
            }
            let mut info = ffi::KittyRenderInfo {
                size: size_of::<ffi::KittyRenderInfo>(),
                ..Default::default()
            };
            let rc = unsafe {
                (api.ghostty_kitty_graphics_placement_render_info)(iter, image, term, &mut info)
            };
            // 仮想配置（Unicodeのプレースホルダ）はviewport_visibleがfalseで来る。未対応なので描かない
            if rc != ffi::SUCCESS || !info.viewport_visible {
                continue;
            }
            let mut key = 0u64;
            unsafe {
                (api.ghostty_kitty_graphics_image_get)(
                    image,
                    ffi::KITTY_IMAGE_GENERATION,
                    (&raw mut key).cast(),
                )
            };
            if !known(key) && !images.iter().any(|i| i.key == key) {
                match read_image(api, image, key) {
                    Some(img) => images.push(img),
                    None => continue,
                }
            }
            let mut z = 0i32;
            unsafe {
                (api.ghostty_kitty_graphics_placement_get)(
                    iter,
                    ffi::KITTY_PLACEMENT_Z,
                    (&raw mut z).cast(),
                )
            };
            placements.push(KittyPlacement {
                image: key,
                col: info.viewport_col,
                row: info.viewport_row,
                x_offset: placement_u32(ffi::KITTY_PLACEMENT_X_OFFSET),
                y_offset: placement_u32(ffi::KITTY_PLACEMENT_Y_OFFSET),
                width: info.pixel_width,
                height: info.pixel_height,
                source: (
                    info.source_x,
                    info.source_y,
                    info.source_width,
                    info.source_height,
                ),
                z,
            });
        }
        (placements, images)
    }
}

impl Drop for Placements {
    fn drop(&mut self) {
        unsafe { (self.api.ghostty_kitty_graphics_placement_iterator_free)(self.raw) };
    }
}

/// 画像の画素をRGBAで読み出す。受信が済んでいなければNone
fn read_image(api: &'static ffi::Api, image: ffi::KittyImage, key: u64) -> Option<KittyImage> {
    let get_u32 = |data| {
        let mut v = 0u32;
        unsafe { (api.ghostty_kitty_graphics_image_get)(image, data, (&raw mut v).cast()) };
        v
    };
    let mut ptr: *const u8 = std::ptr::null();
    let mut len = 0usize;
    unsafe {
        if (api.ghostty_kitty_graphics_image_get)(
            image,
            ffi::KITTY_IMAGE_DATA_PTR,
            (&raw mut ptr).cast(),
        ) != ffi::SUCCESS
        {
            return None;
        }
        (api.ghostty_kitty_graphics_image_get)(
            image,
            ffi::KITTY_IMAGE_DATA_LEN,
            (&raw mut len).cast(),
        );
    }
    if ptr.is_null() || len == 0 {
        return None;
    }
    // SAFETY: 画素は画像の持ち物で、次に端末へ触るまで有効
    let pixels = unsafe { std::slice::from_raw_parts(ptr, len) };
    Some(KittyImage {
        key,
        width: get_u32(ffi::KITTY_IMAGE_WIDTH),
        height: get_u32(ffi::KITTY_IMAGE_HEIGHT),
        rgba: to_rgba(pixels, get_u32(ffi::KITTY_IMAGE_FORMAT))?,
    })
}

/// 画素をRGBAへ揃える（PNGは保存前にRGBAへ展開されるため来ない）
fn to_rgba(pixels: &[u8], format: u32) -> Option<Vec<u8>> {
    Some(match format {
        ffi::KITTY_FORMAT_RGBA => pixels.to_vec(),
        ffi::KITTY_FORMAT_RGB => pixels
            .as_chunks::<3>()
            .0
            .iter()
            .flat_map(|&[r, g, b]| [r, g, b, 255])
            .collect(),
        ffi::KITTY_FORMAT_GRAY_ALPHA => pixels
            .as_chunks::<2>()
            .0
            .iter()
            .flat_map(|&[g, a]| [g, g, g, a])
            .collect(),
        ffi::KITTY_FORMAT_GRAY => pixels.iter().flat_map(|&g| [g, g, g, 255]).collect(),
        _ => return None,
    })
}

/// PNGのペイロード（f=100）を展開するコールバックを登録する。設定はプロセス全体で1つ
pub(super) fn install_png_decoder(api: &'static ffi::Api) {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| unsafe {
        (api.ghostty_sys_set)(
            ffi::SYS_OPT_DECODE_PNG,
            decode_png as ffi::DecodePngFn as *const c_void,
        );
    });
}

unsafe extern "C" fn decode_png(
    _userdata: *mut c_void,
    allocator: *const c_void,
    data: *const u8,
    len: usize,
    out: *mut ffi::SysImage,
) -> bool {
    if data.is_null() || len == 0 || out.is_null() {
        return false;
    }
    let Ok(api) = ffi::api() else {
        return false;
    };
    // SAFETY: libghostty-vtが渡すPNGのバイト列
    let bytes = unsafe { std::slice::from_raw_parts(data, len) };
    let Some((width, height, rgba)) = decode_png_rgba(bytes) else {
        return false;
    };
    let dest = unsafe { (api.ghostty_alloc)(allocator, rgba.len()) };
    if dest.is_null() {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(rgba.as_ptr(), dest, rgba.len());
        *out = ffi::SysImage {
            width,
            height,
            data: dest,
            data_len: rgba.len(),
        };
    }
    true
}

/// PNGをRGBA（8bit）へ展開する
pub(crate) fn decode_png_rgba(bytes: &[u8]) -> Option<(u32, u32, Vec<u8>)> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().ok()?;
    let mut buf = vec![0; reader.output_buffer_size()?];
    let info = reader.next_frame(&mut buf).ok()?;
    buf.truncate(info.buffer_size());
    let format = match info.color_type {
        png::ColorType::Rgba => ffi::KITTY_FORMAT_RGBA,
        png::ColorType::Rgb => ffi::KITTY_FORMAT_RGB,
        png::ColorType::GrayscaleAlpha => ffi::KITTY_FORMAT_GRAY_ALPHA,
        png::ColorType::Grayscale => ffi::KITTY_FORMAT_GRAY,
        png::ColorType::Indexed => return None,
    };
    Some((info.width, info.height, to_rgba(&buf, format)?))
}
