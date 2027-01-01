//! WindowsでIMEの変換候補が出なくなるのを防ぐ。
//!
//! nsh 0.9.0の入力欄（窓なしのRichEdit）では、ウィンドウを一度非アクティブにして戻すと、Google日本語入力などの
//! IMEが変換中の文字だけを出して候補ウィンドウを出さなくなる。IMEを切り替えて戻すと直るので、
//! ウィンドウがアクティブに戻ったら、このプロセスのIME（TIP）をいったん外して付け直し、オン/オフを元に戻す。
//! 新しく作った入力欄も、作った後に付け直すまで候補が出ないことがあるので、入力欄が増えた後にフォーカスが移ったときも付け直す。
//!
//! 付け直すとIMEのオン/オフが変わるので、アプリ内でフォーカスが移っただけ（タブの切り替え、ブラウザタブの
//! WebViewとの行き来など）では付け直さない。IMEの文脈はアプリ内の移動でも外れて付き直すことがあるため、
//! 文脈の付け外しに加えて、アプリ自体が非アクティブになった（`WM_ACTIVATEAPP`）ことも条件にする
//!
//! ただしブラウザタブのWebView（このウィンドウの子）へフォーカスが移って戻ったときは、アプリがアクティブなままでも
//! 候補が出なくなるので付け直す。さらにこのときは、入力コンテキストに残った前の入力欄の位置へ候補が出る
//! （入力欄のRichEditが位置を伝え直さない）。戻った後の最初の変換が終わるまでは、フォーカス中の端末が
//! 知らせたカーソルの位置（[`set_caret`]）を、候補の位置として入力コンテキストへ伝える
//!
//! 拡張のコードはnshのUIスレッドとは別のスレッドで動くため、アクティブに戻ったことはウィンドウプロシージャを
//! 差し替えて（スレッドをまたげない`SetWindowSubclass`ではなく`SetWindowLongPtrW`で）UIスレッドで受け取る
//!
//! 詳細: docs/known-issues/nsh-windows-ime-candidates-vanish-after-reactivation.md
//!
//! ブラウザタブのWebViewからキー入力のフォーカスを取り返す処理（[`reclaim_focus_from_child`]）も、
//! UIスレッドで動かす必要があるので同じ差し替えたプロシージャで受け取る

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
    // 差し替える前に入力欄へフォーカスが移っていると、その知らせ（`WM_IME_SETCONTEXT`）を受け取れないので、
    // 差し替えたときにも入力欄が増えていないかを確かめる
    let any = originals()
        .lock()
        .ok()
        .and_then(|map| map.keys().next().copied());
    if let Some(hwnd) = any {
        // SAFETY: 差し替えたウィンドウへ、UIスレッドで確かめるよう頼む
        unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::PostMessageW(
                hwnd as windows_sys::Win32::Foundation::HWND,
                reset_message(),
                RESET_IF_FIELDS_ADDED,
                0,
            );
        }
    }
}

/// 付け直しの頼みのwparam。入力欄が増えていたときだけ付け直し、オン/オフはその場で読む
#[cfg(windows)]
const RESET_IF_FIELDS_ADDED: usize = 1;

/// 付け直しの頼みのwparam。WebViewから戻った。必ず付け直し（オン/オフはその場で読む）、
/// 次の変換が終わるまで候補の位置を伝える
#[cfg(windows)]
const RESET_AFTER_CHILD: usize = 2;

/// 頼みのwparam。候補の位置を伝え直す（付け直しはしない）
#[cfg(windows)]
const PLACE_CANDIDATES: usize = 3;

/// 頼みのwparam。キー入力のフォーカスが子（ブラウザタブのWebView）にあれば、トップレベルのウィンドウへ戻す
#[cfg(windows)]
const RECLAIM_FOCUS: usize = 4;

/// キー入力のフォーカスがウィンドウの子（ブラウザタブのWebView）にあれば、トップレベルのウィンドウへ戻す。
/// nshの`focus()`はnshの中の入力欄を切り替えるだけで、Win32のフォーカスがWebViewにあると取り返さないため、
/// キーバインドなどで端末へ移っても打った文字がページへ届いてしまう。端末がフォーカスを取るたびに呼ぶ
#[cfg(windows)]
pub(super) fn reclaim_focus_from_child() {
    install();
    let Ok(map) = originals().lock() else {
        return;
    };
    for &hwnd in map.keys() {
        let hwnd = hwnd as windows_sys::Win32::Foundation::HWND;
        // SAFETY: 差し替えたウィンドウの親を問い合わせ、トップレベルのものへUIスレッドで確かめるよう頼む
        unsafe {
            if windows_sys::Win32::UI::WindowsAndMessaging::GetParent(hwnd).is_null() {
                windows_sys::Win32::UI::WindowsAndMessaging::PostMessageW(
                    hwnd,
                    reset_message(),
                    RECLAIM_FOCUS,
                    0,
                );
            }
        }
    }
}

#[cfg(not(windows))]
pub(super) fn reclaim_focus_from_child() {}

#[cfg(windows)]
const WM_IME_SETCONTEXT: u32 = 0x0281;
#[cfg(windows)]
const WM_NCDESTROY: u32 = 0x0082;
#[cfg(windows)]
const WM_KILLFOCUS: u32 = 0x0008;
#[cfg(windows)]
const WM_ACTIVATEAPP: u32 = 0x001C;
#[cfg(windows)]
const WM_IME_STARTCOMPOSITION: u32 = 0x010D;
#[cfg(windows)]
const WM_IME_ENDCOMPOSITION: u32 = 0x010E;
#[cfg(windows)]
const WM_IME_COMPOSITION: u32 = 0x010F;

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
    /// フォーカスがこのウィンドウの子（ブラウザタブのWebView）へ移ったまま、まだ戻っていないか
    in_child: bool,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl Reactivation {
    const NEW: Self = Self {
        app_inactive: false,
        was_open: false,
        in_child: false,
    };

    /// フォーカスが外れる（`WM_KILLFOCUS`）。非アクティブになって戻ったときにはオフにされていて、
    /// IMEの文脈が外れる知らせの頃にはもうオフとして読めるので、ここで読んだオン/オフを覚える
    fn focus_lost(&mut self, open: bool, to_child: bool) {
        self.was_open = open;
        self.in_child = to_child;
    }

    /// IMEの文脈が付いた・外れた（`WM_IME_SETCONTEXT`）。子ウィンドウから戻って付いたときだけtrue
    fn came_back_from_child(&mut self, on: bool) -> bool {
        on && std::mem::take(&mut self.in_child)
    }

    /// 今のオン/オフのまま付け直す
    fn keep_open_state(&mut self, open: bool) {
        self.was_open = open;
    }

    /// アプリがアクティブになった・非アクティブになった（`WM_ACTIVATEAPP`）
    fn app_activation_changed(&mut self, active: bool) {
        if !active {
            self.app_inactive = true;
        }
    }

    /// 付け直した後に入力欄が増えていた。アクティブなら今のオン/オフのまま付け直す（trueを返す）。
    /// 非アクティブなら、次にアクティブに戻ったときに付け直す
    fn fields_added(&mut self, active: bool, open: bool) -> bool {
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

/// 最後にIMEを付け直したときにあった入力欄（TSFの文書のアドレス）。新しく作った入力欄は、作った後にIMEを
/// 付け直すまで候補が出ないことがある（起動直後の端末、後から開いたタブ・ポップアップ・ダイアログの入力欄のどれでも
/// 起きる）。入力欄はそれぞれTSFの文書を作る（RichEditの`SES_USECTF`）ので、フォーカスが移ったときに
/// ここに無い文書が増えていたら付け直す。付け直すと、その時点であった入力欄はどれも候補が出るようになる。
/// TSFのフォーカス（`ITfThreadMgr::GetFocus`）は入力欄を移っても同じ文書を指したままなので、どの入力欄へ
/// 移ったかでは見分けられない
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Default, PartialEq)]
struct Settled(Vec<usize>);

#[cfg_attr(not(windows), allow(dead_code))]
impl Settled {
    const NEW: Self = Self(Vec::new());

    /// 付け直した後に増えた文書があるか。閉じた入力欄の文書は忘れる（同じアドレスで作り直された文書を、
    /// 付け直し済みと取り違えないため）
    fn has_new(&mut self, existing: &[usize]) -> bool {
        self.0.retain(|d| existing.contains(d));
        existing.iter().any(|d| !self.0.contains(d))
    }
}

/// UIスレッドだけが触る
#[cfg(windows)]
static SETTLED: std::sync::Mutex<Settled> = std::sync::Mutex::new(Settled::NEW);

/// このスレッドのTSFの文書（入力欄ごとに1つ）。アドレスで見分ける
#[cfg(windows)]
mod documents {
    use windows::{
        Win32::{
            System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
            UI::TextServices::{CLSID_TF_ThreadMgr, ITfDocumentMgr, ITfThreadMgr},
        },
        core::Interface,
    };

    fn thread_manager() -> Option<ITfThreadMgr> {
        // SAFETY: このスレッドのTSFの管理を受け取るだけ（スレッドに1つで、作り直されない）
        unsafe { CoCreateInstance(&CLSID_TF_ThreadMgr, None, CLSCTX_INPROC_SERVER).ok() }
    }

    /// 今ある文書すべて
    pub(super) fn all() -> Vec<usize> {
        let mut found = Vec::new();
        // SAFETY: 文書を列挙するだけ
        unsafe {
            let Some(list) = thread_manager().and_then(|m| m.EnumDocumentMgrs().ok()) else {
                return found;
            };
            let mut one: [Option<ITfDocumentMgr>; 1] = [None];
            let mut fetched = 0u32;
            while list.Next(&mut one, &mut fetched).is_ok() && fetched == 1 {
                if let Some(document) = one[0].take() {
                    found.push(document.as_raw() as usize);
                }
            }
        }
        found
    }
}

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
        if wparam == RECLAIM_FOCUS {
            // SAFETY: このスレッドのフォーカスを問い合わせ、このウィンドウの子にあるときだけ自分へ移す。
            // 子のWebViewは別のスレッドのウィンドウだが、親子のウィンドウは入力の状態を共有するのでここから見える
            unsafe {
                use windows_sys::Win32::UI::{
                    Input::KeyboardAndMouse::{GetFocus, SetFocus},
                    WindowsAndMessaging::IsChild,
                };
                let focus = GetFocus();
                if !focus.is_null() && IsChild(hwnd, focus) != 0 {
                    SetFocus(hwnd);
                }
            }
            return 0;
        }
        if wparam == RESET_IF_FIELDS_ADDED {
            let existing = documents::all();
            if !SETTLED
                .lock()
                .is_ok_and(|mut settled| settled.has_new(&existing))
            {
                return 0;
            }
            // SAFETY: このスレッドのアクティブなウィンドウを問い合わせるだけ
            let active =
                !unsafe { windows_sys::Win32::UI::Input::KeyboardAndMouse::GetActiveWindow() }
                    .is_null();
            let open = active && input_method_open(hwnd);
            if !REACTIVATION
                .lock()
                .is_ok_and(|mut state| state.fields_added(active, open))
            {
                return 0;
            }
        }
        if wparam == PLACE_CANDIDATES {
            if PLACING.load(std::sync::atomic::Ordering::Relaxed) {
                place_candidates(hwnd);
            }
            return 0;
        }
        if wparam == RESET_AFTER_CHILD {
            let open = input_method_open(hwnd);
            if let Ok(mut state) = REACTIVATION.lock() {
                state.keep_open_state(open);
            }
            PLACE_TARGET.store(hwnd as isize, std::sync::atomic::Ordering::Relaxed);
            PLACING.store(true, std::sync::atomic::Ordering::Relaxed);
        }
        reset_input_processor(hwnd);
        if wparam == RESET_AFTER_CHILD {
            place_candidates(hwnd);
        }
        return 0;
    }
    if msg == WM_KILLFOCUS {
        let open = input_method_open(hwnd);
        let to = wparam as windows_sys::Win32::Foundation::HWND;
        // SAFETY: フォーカスの移り先がこのウィンドウの子かを調べるだけ
        let to_child = !to.is_null()
            && unsafe { windows_sys::Win32::UI::WindowsAndMessaging::IsChild(hwnd, to) } != 0;
        // WebViewも差し替えているので、WebViewから親へ戻るときの知らせもここへ来る。
        // それで子へ移った印を消すと、戻ったときに付け直せない
        // SAFETY: フォーカスの移り先がこのウィンドウの親かを調べるだけ
        let to_parent = !to.is_null()
            && unsafe { windows_sys::Win32::UI::WindowsAndMessaging::IsChild(to, hwnd) } != 0;
        if !to_parent && let Ok(mut state) = REACTIVATION.lock() {
            state.focus_lost(open, to_child);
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
    // 入力欄（RichEdit）が変換の始まりに候補の位置を伝えることがあるので、その後で上書きする
    if matches!(msg, WM_IME_STARTCOMPOSITION | WM_IME_COMPOSITION)
        && PLACING.load(std::sync::atomic::Ordering::Relaxed)
    {
        place_candidates(hwnd);
    }
    if msg == WM_IME_ENDCOMPOSITION {
        PLACING.store(false, std::sync::atomic::Ordering::Relaxed);
    }
    if msg == WM_IME_SETCONTEXT {
        let reactivated = REACTIVATION
            .lock()
            .is_ok_and(|mut state| state.context_changed(wparam != 0));
        // WebViewへ移ったときにWebView自身へ届く文脈の知らせでは、戻ったことにしない
        // SAFETY: このウィンドウの親を問い合わせるだけ
        let is_child =
            !unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetParent(hwnd) }.is_null();
        let came_back = !is_child
            && REACTIVATION
                .lock()
                .is_ok_and(|mut state| state.came_back_from_child(wparam != 0));
        // 切り替えはこのメッセージの処理を終えてから行う（処理の途中でIMEを入れ替えない）。
        // アプリ内でフォーカスが移ったときは、付け直した後に入力欄が増えていないかを確かめる
        let request = if reactivated {
            Some(0)
        } else if came_back {
            Some(RESET_AFTER_CHILD)
        } else if wparam != 0 {
            Some(RESET_IF_FIELDS_ADDED)
        } else {
            None
        };
        if let Some(request) = request {
            // SAFETY: このウィンドウ宛てに、後で切り替えるよう頼む
            unsafe {
                PostMessageW(hwnd, reset_message(), request, 0);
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

/// フォーカス中の端末（[`new_caret_owner`]の番号）と、そのカーソル（ルートビュー上の左上の座標と行の高さ、ポイント）
static CARET: std::sync::Mutex<Option<(usize, [f32; 3])>> = std::sync::Mutex::new(None);

/// [`set_caret`]で知らせる端末を見分ける番号を新しく取る
pub(super) fn new_caret_owner() -> usize {
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(1);
    NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

/// WebViewから戻った後、最初の変換が終わるまで候補の位置を自分で伝えるか
#[cfg(windows)]
static PLACING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 候補の位置を伝え直すよう頼む先（差し替えたトップレベルのウィンドウ）
#[cfg(windows)]
static PLACE_TARGET: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);

/// フォーカス中の端末が、カーソルの位置（ルートビュー上の左上の座標と行の高さ、ポイント）を知らせる。
/// フォーカスを失った端末はNoneを渡す（別の端末が知らせた位置は消さない）。
/// 端末の部品は拡張のスレッドで動くので、候補の位置を伝えるのはUIスレッドへ頼む
// Windows以外では後ろの処理が無く`return`が要らなく見えるが、Windowsでは頼みを送らずに抜けるのに要る
#[cfg_attr(not(windows), allow(clippy::needless_return))]
pub(super) fn set_caret(owner: usize, caret: Option<[f32; 3]>) {
    if let Ok(mut slot) = CARET.lock() {
        match caret {
            Some(caret) => *slot = Some((owner, caret)),
            None if slot.is_some_and(|(o, _)| o == owner) => *slot = None,
            None => return,
        }
    }
    #[cfg(windows)]
    {
        let target = PLACE_TARGET.load(std::sync::atomic::Ordering::Relaxed);
        if target != 0 && PLACING.load(std::sync::atomic::Ordering::Relaxed) {
            // SAFETY: 差し替えたウィンドウへ、UIスレッドで位置を伝えるよう頼む
            unsafe {
                windows_sys::Win32::UI::WindowsAndMessaging::PostMessageW(
                    target as windows_sys::Win32::Foundation::HWND,
                    reset_message(),
                    PLACE_CANDIDATES,
                    0,
                );
            }
        }
    }
}

/// IMEの候補をフォーカス中の端末のカーソルの下に出すよう、入力コンテキストへ伝える。
/// 入力欄（RichEdit）が伝えるのと同じ形（カーソルの1文字ぶんを避けて出す）にする
#[cfg(windows)]
fn place_candidates(hwnd: windows_sys::Win32::Foundation::HWND) {
    use windows_sys::Win32::{
        Foundation::{POINT, RECT},
        UI::{
            HiDpi::GetDpiForWindow,
            Input::Ime::{
                CANDIDATEFORM, CFS_EXCLUDE, ImmGetContext, ImmReleaseContext, ImmSetCandidateWindow,
            },
        },
    };
    let Some((_, [x, y, h])) = CARET.lock().ok().and_then(|c| *c) else {
        return;
    };
    // SAFETY: このウィンドウのDPIを問い合わせるだけ
    let scale = unsafe { GetDpiForWindow(hwnd) } as f32 / 96.0;
    let scale = if scale > 0.0 { scale } else { 1.0 };
    let (left, top) = ((x * scale).round() as i32, (y * scale).round() as i32);
    let bottom = top + (h * scale).round() as i32;
    let form = CANDIDATEFORM {
        dwIndex: 0,
        dwStyle: CFS_EXCLUDE,
        ptCurrentPos: POINT { x: left, y: top },
        rcArea: RECT {
            left,
            top,
            right: left + (bottom - top),
            bottom,
        },
    };
    // SAFETY: 入力コンテキストを借りて候補の位置を伝え、返す
    unsafe {
        let himc = ImmGetContext(hwnd);
        if himc.is_null() {
            return;
        }
        ImmSetCandidateWindow(himc, &form);
        ImmReleaseContext(hwnd, himc);
    }
}

/// このモジュールがUIスレッドへ頼むメッセージ（IMEの付け直し・候補の位置。wparamで分ける）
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
        if let Ok(mut settled) = SETTLED.lock() {
            *settled = Settled(documents::all());
        }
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
    use super::{Reactivation, Settled};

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
    fn resets_at_once_when_fields_were_added_while_active() {
        let mut state = Reactivation::default();
        assert!(state.fields_added(true, true));
        assert!(state.was_open);
        // 付け直した後のアプリ内のフォーカスの移動では付け直さない
        assert!(!state.context_changed(true));
    }

    #[test]
    fn resets_on_the_next_activation_when_fields_were_added_while_inactive() {
        let mut state = Reactivation::default();
        assert!(!state.fields_added(false, false));
        assert!(state.context_changed(true));
        assert!(!state.context_changed(true));
    }

    #[test]
    fn keeps_the_open_state_read_each_time_fields_were_added() {
        let mut state = Reactivation::default();
        assert!(state.fields_added(true, true));
        assert!(state.was_open);
        // オフにしてから別の新しいタブへ移ったら、オフのまま付け直す
        assert!(state.fields_added(true, false));
        assert!(!state.was_open);
    }

    #[test]
    fn finds_documents_added_after_the_last_reset() {
        let mut settled = Settled(vec![1, 2]);
        assert!(!settled.has_new(&[1, 2]));
        // 入力欄を閉じただけなら付け直さない
        assert!(!settled.has_new(&[1]));
        assert!(settled.has_new(&[1, 3]));
    }

    #[test]
    fn does_not_mistake_a_document_made_again_at_a_closed_ones_address() {
        let mut settled = Settled(vec![1, 2]);
        assert!(!settled.has_new(&[1]));
        // 閉じた2と同じアドレスで作り直された文書は新しい
        assert!(settled.has_new(&[1, 2]));
    }

    #[test]
    fn remembers_the_open_state_at_the_last_focus_loss() {
        let mut state = Reactivation::default();
        state.focus_lost(true, false);
        assert!(state.was_open);
        state.focus_lost(false, false);
        assert!(!state.was_open);
    }

    #[test]
    fn resets_once_when_the_focus_comes_back_from_a_child_window() {
        let mut state = Reactivation::default();
        state.focus_lost(true, true);
        // 子ウィンドウから戻って文脈が外れる知らせでは付け直さず、付いたときに1回だけ付け直す
        assert!(!state.came_back_from_child(false));
        assert!(state.came_back_from_child(true));
        assert!(!state.came_back_from_child(true));
    }

    #[test]
    fn does_not_reset_when_the_focus_moves_to_another_window() {
        let mut state = Reactivation::default();
        state.focus_lost(true, false);
        assert!(!state.came_back_from_child(true));
    }
}
