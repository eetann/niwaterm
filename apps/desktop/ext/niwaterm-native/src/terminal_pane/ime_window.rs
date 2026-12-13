//! WindowsでIMEの変換候補が出なくなるのを防ぐ。
//!
//! nsh 0.9.0の入力欄（窓なしのRichEdit）では、ウィンドウを一度非アクティブにして戻すと、Google日本語入力などの
//! IMEが変換中の文字だけを出して候補ウィンドウを出さなくなる。IMEを切り替えて戻すと直るので、
//! ウィンドウがアクティブに戻ったら、このプロセスのIME（TIP）をいったん外して付け直し、オン/オフを元に戻す。
//!
//! 拡張のコードはnshのUIスレッドとは別のスレッドで動くため、アクティブに戻ったことはウィンドウプロシージャを
//! 差し替えて（スレッドをまたげない`SetWindowSubclass`ではなく`SetWindowLongPtrW`で）UIスレッドで受け取る
//!
//! 詳細: docs/known-issues/nsh-windows-ime-candidates-vanish-after-reactivation.md

/// このプロセスの見えているトップレベルウィンドウと、それと同じスレッドの子ウィンドウのうち、
/// まだ差し替えていないものを差し替える（ブラウザタブのWebViewなど、別のスレッドのウィンドウには触らない）。
/// 何度呼んでもよい。一時ウィンドウは後から増えるので、端末がフォーカスを取るたびに呼ぶ
#[cfg(windows)]
pub(super) fn install() {
    use windows_sys::Win32::{
        Foundation::{HWND, LPARAM},
        System::Threading::GetCurrentProcessId,
        UI::WindowsAndMessaging::{
            EnumChildWindows, EnumWindows, GetWindowThreadProcessId, IsWindowVisible,
        },
    };

    unsafe extern "system" fn child(hwnd: HWND, owner_thread: LPARAM) -> windows_sys::core::BOOL {
        // SAFETY: 列挙で受け取ったウィンドウの持ち主のスレッドを調べるだけ
        let thread = unsafe { GetWindowThreadProcessId(hwnd, core::ptr::null_mut()) };
        if thread as LPARAM == owner_thread {
            hook(hwnd);
        }
        1
    }
    unsafe extern "system" fn top(hwnd: HWND, _: LPARAM) -> windows_sys::core::BOOL {
        let mut pid = 0u32;
        // SAFETY: 列挙で受け取ったウィンドウの持ち主を調べ、このプロセスのものとその子だけを差し替える
        unsafe {
            let thread = GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == GetCurrentProcessId() && IsWindowVisible(hwnd) != 0 {
                hook(hwnd);
                EnumChildWindows(hwnd, Some(child), thread as LPARAM);
            }
        }
        1
    }
    // SAFETY: トップレベルウィンドウを列挙するだけ
    unsafe {
        EnumWindows(Some(top), 0);
    }
}

#[cfg(not(windows))]
pub(super) fn install() {}

#[cfg(windows)]
const WM_IME_SETCONTEXT: u32 = 0x0281;
#[cfg(windows)]
const WM_NCDESTROY: u32 = 0x0082;
#[cfg(windows)]
const WM_KILLFOCUS: u32 = 0x0008;

#[cfg(windows)]
type Originals = std::sync::Mutex<std::collections::HashMap<isize, isize>>;

/// 差し替えたウィンドウと、元のウィンドウプロシージャ（どちらもアドレスの値）
#[cfg(windows)]
fn originals() -> &'static Originals {
    static ORIGINALS: std::sync::OnceLock<Originals> = std::sync::OnceLock::new();
    ORIGINALS.get_or_init(Default::default)
}

/// IMEの文脈が外れた（ウィンドウが非アクティブになった）まま、まだ戻っていないか。UIスレッドだけが触る
#[cfg(windows)]
static DEACTIVATED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 非アクティブになる直前にIMEがオンだったか
#[cfg(windows)]
static WAS_OPEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(windows)]
fn hook(hwnd: windows_sys::Win32::Foundation::HWND) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GWLP_WNDPROC, SetWindowLongPtrW};
    let Ok(mut map) = originals().lock() else {
        return;
    };
    if map.contains_key(&(hwnd as isize)) {
        return;
    }
    // SAFETY: 同じプロセスのウィンドウのプロシージャを差し替える。元のものは呼び出しのために控える
    let previous =
        unsafe { SetWindowLongPtrW(hwnd, GWLP_WNDPROC, window_proc as *const () as isize) };
    if previous != 0 {
        map.insert(hwnd as isize, previous);
    }
}

#[cfg(windows)]
unsafe extern "system" fn window_proc(
    hwnd: windows_sys::Win32::Foundation::HWND,
    msg: u32,
    wparam: windows_sys::Win32::Foundation::WPARAM,
    lparam: windows_sys::Win32::Foundation::LPARAM,
) -> windows_sys::Win32::Foundation::LRESULT {
    use std::sync::atomic::Ordering;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallWindowProcW, DefWindowProcW, PostMessageW, WNDPROC,
    };
    // 元のプロシージャの中で同じウィンドウへ送られたメッセージもここへ戻るので、ロックは持ったまま呼ばない
    let previous = originals()
        .lock()
        .ok()
        .and_then(|map| map.get(&(hwnd as isize)).copied());
    let Some(previous) = previous else {
        // SAFETY: 控えが無いウィンドウは既定の処理に任せる
        return unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) };
    };
    if msg == reset_message() {
        reset_input_processor(hwnd);
        return 0;
    }
    // フォーカスが外れる直前のオン/オフを覚えておく。非アクティブになって戻ったときにはオフにされていて、
    // IMEの文脈が外れる知らせ（WM_IME_SETCONTEXT）の頃にはもうオフとして読める
    if msg == WM_KILLFOCUS {
        WAS_OPEN.store(
            input_method_open(hwnd),
            std::sync::atomic::Ordering::Relaxed,
        );
    }
    // SAFETY: SetWindowLongPtrWが返した元のプロシージャのアドレス
    let previous: WNDPROC = unsafe { std::mem::transmute::<isize, WNDPROC>(previous) };
    // SAFETY: 受け取ったメッセージをそのまま元のプロシージャ（nsh）へ渡す
    let result = unsafe { CallWindowProcW(previous, hwnd, msg, wparam, lparam) };
    if msg == WM_IME_SETCONTEXT {
        if wparam == 0 {
            DEACTIVATED.store(true, Ordering::Relaxed);
        } else if DEACTIVATED.swap(false, Ordering::Relaxed) {
            // 切り替えはこのメッセージの処理を終えてから行う（処理の途中でIMEを入れ替えない）
            // SAFETY: このウィンドウ宛てに、後で切り替えるよう頼む
            unsafe {
                PostMessageW(hwnd, reset_message(), 0, 0);
            }
        }
    }
    if msg == WM_NCDESTROY
        && let Ok(mut map) = originals().lock()
    {
        map.remove(&(hwnd as isize));
    }
    result
}

/// IMEを切り替え直すよう頼む、このモジュールのメッセージ
#[cfg(windows)]
fn reset_message() -> u32 {
    use windows_sys::Win32::UI::WindowsAndMessaging::RegisterWindowMessageW;
    static MESSAGE: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
    *MESSAGE.get_or_init(|| {
        let name: Vec<u16> = "niwaterm.ime.reset\0".encode_utf16().collect();
        // SAFETY: 終端付きの名前を渡す
        unsafe { RegisterWindowMessageW(name.as_ptr()) }
    })
}

#[cfg(windows)]
const WM_IME_CONTROL: u32 = 0x0283;
#[cfg(windows)]
const IMC_GETOPENSTATUS: usize = 0x0005;
#[cfg(windows)]
const IMC_SETOPENSTATUS: usize = 0x0006;

/// IMEの既定のウィンドウ（オン/オフの問い合わせ先）
#[cfg(windows)]
fn default_ime_window(
    hwnd: windows_sys::Win32::Foundation::HWND,
) -> Option<windows_sys::Win32::Foundation::HWND> {
    // SAFETY: このウィンドウのIMEの既定ウィンドウを問い合わせるだけ
    let ime = unsafe { windows_sys::Win32::UI::Input::Ime::ImmGetDefaultIMEWnd(hwnd) };
    (!ime.is_null()).then_some(ime)
}

/// IMEがオンか
#[cfg(windows)]
fn input_method_open(hwnd: windows_sys::Win32::Foundation::HWND) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::SendMessageW;
    default_ime_window(hwnd).is_some_and(|ime| {
        // SAFETY: IMEの既定ウィンドウへの問い合わせ
        unsafe { SendMessageW(ime, WM_IME_CONTROL, IMC_GETOPENSTATUS, 0) != 0 }
    })
}

/// IMEをオンにする
#[cfg(windows)]
fn reopen_input_method(hwnd: windows_sys::Win32::Foundation::HWND) {
    use windows_sys::Win32::UI::WindowsAndMessaging::SendMessageW;
    if let Some(ime) = default_ime_window(hwnd) {
        // SAFETY: IMEの既定ウィンドウへ、オンにするよう伝える
        unsafe {
            SendMessageW(ime, WM_IME_CONTROL, IMC_SETOPENSTATUS, 1);
        }
    }
}

/// IMEを付け直した後、オンに戻すタイマーのid（"niwaIMEo"）と待つ時間
#[cfg(windows)]
const REOPEN_TIMER: usize = 0x6e69_7761_494d_456f;
#[cfg(windows)]
const REOPEN_DELAY_MS: u32 = 150;
/// IMEをオンに戻す回数と、残りの回数
#[cfg(windows)]
const REOPEN_TIMES: u32 = 4;
#[cfg(windows)]
static REOPEN_LEFT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// このプロセスで使っているIME（TIP）を外して付け直す。付け直すとIMEのオン/オフも切れるので、
/// オンだったら付け直しが済んだ後でオンに戻す
#[cfg(windows)]
fn reset_input_processor(hwnd: windows_sys::Win32::Foundation::HWND) {
    use windows::Win32::{
        System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
        UI::{
            Input::KeyboardAndMouse::HKL,
            TextServices::{
                CLSID_TF_InputProcessorProfiles, GUID_TFCAT_TIP_KEYBOARD,
                ITfInputProcessorProfileMgr, TF_INPUTPROCESSORPROFILE, TF_IPPMF_FORPROCESS,
                TF_PROFILETYPE_INPUTPROCESSOR,
            },
        },
    };
    // SAFETY: UIスレッドで、このスレッドのプロファイル管理を使う
    unsafe {
        let Ok(profiles) = CoCreateInstance::<_, ITfInputProcessorProfileMgr>(
            &CLSID_TF_InputProcessorProfiles,
            None,
            CLSCTX_INPROC_SERVER,
        ) else {
            return;
        };
        let mut active = TF_INPUTPROCESSORPROFILE::default();
        if profiles
            .GetActiveProfile(&GUID_TFCAT_TIP_KEYBOARD, &mut active)
            .is_err()
            || active.dwProfileType != TF_PROFILETYPE_INPUTPROCESSOR
        {
            return;
        }
        let was_open = WAS_OPEN.load(std::sync::atomic::Ordering::Relaxed);
        let _ = profiles.DeactivateProfile(
            TF_PROFILETYPE_INPUTPROCESSOR,
            active.langid,
            &active.clsid,
            &active.guidProfile,
            HKL::default(),
            TF_IPPMF_FORPROCESS,
        );
        let _ = profiles.ActivateProfile(
            TF_PROFILETYPE_INPUTPROCESSOR,
            active.langid,
            &active.clsid,
            &active.guidProfile,
            HKL::default(),
            TF_IPPMF_FORPROCESS,
        );
        if was_open {
            // 付け直しはこの後で非同期に済み、そのときIMEはオフから始め直す。済む時刻は決まらないので、
            // 少し待ってから何度かオンに戻す
            unsafe extern "system" fn reopen_later(
                hwnd: windows_sys::Win32::Foundation::HWND,
                _: u32,
                id: usize,
                _: u32,
            ) {
                use std::sync::atomic::Ordering;
                reopen_input_method(hwnd);
                if REOPEN_LEFT.fetch_sub(1, Ordering::Relaxed) <= 1 {
                    // SAFETY: 自分のタイマーを止める
                    unsafe {
                        windows_sys::Win32::UI::WindowsAndMessaging::KillTimer(hwnd, id);
                    }
                }
            }
            REOPEN_LEFT.store(REOPEN_TIMES, std::sync::atomic::Ordering::Relaxed);
            let _ = windows_sys::Win32::UI::WindowsAndMessaging::SetTimer(
                hwnd,
                REOPEN_TIMER,
                REOPEN_DELAY_MS,
                Some(reopen_later),
            );
        }
    }
}
