//! WindowsでIMEの変換候補が出なくなるのを防ぐ。
//!
//! nsh 0.9.0の入力欄（窓なしのRichEdit）では、ウィンドウを一度非アクティブにして戻すと、Google日本語入力などの
//! IMEが変換中の文字だけを出して候補ウィンドウを出さなくなる。IMEを切り替えて戻すと直るので、
//! ウィンドウがアクティブに戻ったら、このプロセスのIME（TIP）をいったん外して付け直し、オン/オフを元に戻す。
//!
//! 付け直すとIMEのオン/オフが変わるので、アプリ内でフォーカスが移っただけ（タブの切り替え、ブラウザタブの
//! WebViewとの行き来など）では付け直さない。IMEの文脈はアプリ内の移動でも外れて付き直すことがあるため、
//! 文脈の付け外しに加えて、アプリ自体が非アクティブになった（`WM_ACTIVATEAPP`）ことも条件にする
//!
//! 拡張のコードはnshのUIスレッドとは別のスレッドで動くため、アクティブに戻ったことはウィンドウプロシージャを
//! 差し替えて（スレッドをまたげない`SetWindowSubclass`ではなく`SetWindowLongPtrW`で）UIスレッドで受け取る
//!
//! 詳細: docs/known-issues/nsh-windows-ime-candidates-vanish-after-reactivation.md

/// このプロセスの見えているトップレベルウィンドウと、それと同じスレッドの子ウィンドウのうち、
/// まだ差し替えていないものを差し替える（ブラウザタブのWebViewなど、別のスレッドのウィンドウには触らない）。
/// 何度呼んでもよい。一時ウィンドウは後から増えるので、端末がフォーカスを取るたびに呼ぶ。
/// `new_field`は、その端末が初めてフォーカスを取ったか
#[cfg(windows)]
pub(super) fn install(new_field: bool) {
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
    // 新しく作った入力欄は、作った後にIMEを付け直すまで候補が出ないことがある（起動直後の端末、
    // 後から開いたタブ・ポップアップのどれでも起きる）。そのため端末が初めてフォーカスを取ったときにも付け直す。
    // 差し替える前のアクティブの切り替えを取りこぼしたときも、これで付け直される
    let any = originals()
        .lock()
        .ok()
        .and_then(|map| map.keys().next().copied());
    if new_field && let Some(hwnd) = any {
        // SAFETY: 差し替えたウィンドウへ、UIスレッドで付け直すよう頼む
        unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::PostMessageW(
                hwnd as windows_sys::Win32::Foundation::HWND,
                reset_message(),
                RESET_FOR_NEW_FIELD,
                0,
            );
        }
    }
}

/// 付け直しの頼みのwparam。新しい入力欄が初めてフォーカスを取ったときのもので、オン/オフをその場で読む
#[cfg(windows)]
const RESET_FOR_NEW_FIELD: usize = 1;

#[cfg(not(windows))]
pub(super) fn install(_new_field: bool) {}

#[cfg(windows)]
const WM_IME_SETCONTEXT: u32 = 0x0281;
#[cfg(windows)]
const WM_NCDESTROY: u32 = 0x0082;
#[cfg(windows)]
const WM_KILLFOCUS: u32 = 0x0008;
#[cfg(windows)]
const WM_ACTIVATEAPP: u32 = 0x001C;

#[cfg(windows)]
type Originals = std::sync::Mutex<std::collections::HashMap<isize, isize>>;

/// 差し替えたウィンドウと、元のウィンドウプロシージャ（どちらもアドレスの値）
#[cfg(windows)]
fn originals() -> &'static Originals {
    static ORIGINALS: std::sync::OnceLock<Originals> = std::sync::OnceLock::new();
    ORIGINALS.get_or_init(Default::default)
}

/// ウィンドウのメッセージの並びから、アクティブに戻ったこととその直前のIMEのオン/オフを読み取る
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Default)]
struct Reactivation {
    /// アプリ自体が非アクティブになった（`WM_ACTIVATEAPP`）まま、IMEの文脈がまだ付き直していないか
    app_inactive: bool,
    /// フォーカスが外れる直前にIMEがオンだったか
    was_open: bool,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl Reactivation {
    const NEW: Self = Self {
        app_inactive: false,
        was_open: false,
    };

    /// フォーカスが外れる（`WM_KILLFOCUS`）。非アクティブになって戻ったときにはオフにされていて、
    /// IMEの文脈が外れる知らせの頃にはもうオフとして読めるので、ここで読んだオン/オフを覚える
    fn focus_lost(&mut self, open: bool) {
        self.was_open = open;
    }

    /// アプリがアクティブになった・非アクティブになった（`WM_ACTIVATEAPP`）
    fn app_activation_changed(&mut self, active: bool) {
        if !active {
            self.app_inactive = true;
        }
    }

    /// 新しい入力欄が初めてフォーカスを取った。アクティブなら今のオン/オフのまま付け直す（trueを返す）。
    /// 非アクティブなら、次にアクティブに戻ったときに付け直す
    fn new_field_focused(&mut self, active: bool, open: bool) -> bool {
        if active {
            self.was_open = open;
        } else {
            self.app_inactive = true;
        }
        active
    }

    /// IMEの文脈が付いた・外れた（`WM_IME_SETCONTEXT`）。アプリが非アクティブになってから付いたときだけtrue。
    /// アプリ内のフォーカスの移動で外れて付き直したときはIMEを付け直さない
    fn context_changed(&mut self, active: bool) -> bool {
        active && std::mem::take(&mut self.app_inactive)
    }
}

/// UIスレッドだけが触る
#[cfg(windows)]
static REACTIVATION: std::sync::Mutex<Reactivation> = std::sync::Mutex::new(Reactivation::NEW);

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
        if wparam == RESET_FOR_NEW_FIELD {
            // SAFETY: このスレッドのアクティブなウィンドウを問い合わせるだけ
            let active =
                !unsafe { windows_sys::Win32::UI::Input::KeyboardAndMouse::GetActiveWindow() }
                    .is_null();
            let open = active && input_method_open(hwnd);
            if !REACTIVATION
                .lock()
                .is_ok_and(|mut state| state.new_field_focused(active, open))
            {
                return 0;
            }
        }
        reset_input_processor(hwnd);
        return 0;
    }
    if msg == WM_KILLFOCUS {
        let open = input_method_open(hwnd);
        if let Ok(mut state) = REACTIVATION.lock() {
            state.focus_lost(open);
        }
    }
    if msg == WM_ACTIVATEAPP
        && let Ok(mut state) = REACTIVATION.lock()
    {
        state.app_activation_changed(wparam != 0);
    }
    // SAFETY: SetWindowLongPtrWが返した元のプロシージャのアドレス
    let previous: WNDPROC = unsafe { std::mem::transmute::<isize, WNDPROC>(previous) };
    // SAFETY: 受け取ったメッセージをそのまま元のプロシージャ（nsh）へ渡す
    let result = unsafe { CallWindowProcW(previous, hwnd, msg, wparam, lparam) };
    if msg == WM_IME_SETCONTEXT
        && REACTIVATION
            .lock()
            .is_ok_and(|mut state| state.context_changed(wparam != 0))
    {
        // 切り替えはこのメッセージの処理を終えてから行う（処理の途中でIMEを入れ替えない）
        // SAFETY: このウィンドウ宛てに、後で切り替えるよう頼む
        unsafe {
            PostMessageW(hwnd, reset_message(), 0, 0);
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
        let was_open = REACTIVATION.lock().is_ok_and(|state| state.was_open);
        // IMEのオン/オフが勝手に変わったと言われたときに、付け直しが走ったかをログから追えるようにする
        log::warn!("[ime] reactivated; resetting the input processor (was_open={was_open})");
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

#[cfg(test)]
mod tests {
    use super::Reactivation;

    #[test]
    fn does_not_reset_when_the_context_is_first_set() {
        let mut state = Reactivation::default();
        assert!(!state.context_changed(true));
    }

    #[test]
    fn resets_once_when_the_app_comes_back() {
        let mut state = Reactivation::default();
        state.app_activation_changed(false);
        assert!(!state.context_changed(false));
        state.app_activation_changed(true);
        assert!(state.context_changed(true));
        // アクティブなままフォーカスが移って文脈がもう一度付いても、付け直さない
        assert!(!state.context_changed(false));
        assert!(!state.context_changed(true));
    }

    #[test]
    fn does_not_reset_when_the_context_comes_back_within_the_app() {
        let mut state = Reactivation::default();
        assert!(!state.context_changed(false));
        assert!(!state.context_changed(true));
    }

    #[test]
    fn resets_once_even_if_the_app_is_deactivated_twice() {
        let mut state = Reactivation::default();
        state.app_activation_changed(false);
        state.app_activation_changed(false);
        assert!(!state.context_changed(false));
        assert!(state.context_changed(true));
        assert!(!state.context_changed(true));
    }

    #[test]
    fn resets_at_once_when_a_new_field_is_focused_while_active() {
        let mut state = Reactivation::default();
        assert!(state.new_field_focused(true, true));
        assert!(state.was_open);
        // 付け直した後のアプリ内のフォーカスの移動では付け直さない
        assert!(!state.context_changed(true));
    }

    #[test]
    fn resets_on_the_next_activation_when_a_new_field_is_focused_while_inactive() {
        let mut state = Reactivation::default();
        assert!(!state.new_field_focused(false, false));
        assert!(state.context_changed(true));
        assert!(!state.context_changed(true));
    }

    #[test]
    fn keeps_the_open_state_read_when_each_new_field_is_focused() {
        let mut state = Reactivation::default();
        assert!(state.new_field_focused(true, true));
        assert!(state.was_open);
        // オフにしてから別の新しいタブへ移ったら、オフのまま付け直す
        assert!(state.new_field_focused(true, false));
        assert!(!state.was_open);
    }

    #[test]
    fn remembers_the_open_state_at_the_last_focus_loss() {
        let mut state = Reactivation::default();
        state.focus_lost(true);
        assert!(state.was_open);
        state.focus_lost(false);
        assert!(!state.was_open);
    }
}
