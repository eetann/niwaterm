//! Windowsで、他のアプリが前面にいるときもこのアプリのウィンドウを前面へ出せるようにする。
//!
//! nsh 0.9.0の`WindowRef.focus()`は素の`SetForegroundWindow`を呼ぶだけなので、他のアプリが前面にいると
//! （CLIの`tab focus`など）OSに拒まれ、タスクバーが点滅するだけになる。Altキーを押している間は
//! OSがこの制限を解くので、Altの押し下げを合成してから自分のウィンドウを前面へ出し、このプロセスを
//! 前面のプロセスにしておく。後から処理される`focus()`は前面のプロセスからの呼び出しになるので通り、
//! 狙いのウィンドウへ移る
//!
//! 詳細: docs/known-issues/nsh-windows-focus-from-background-is-refused.md

/// このプロセスを前面のプロセスにする。既に前面なら何もしない。`WindowRef.focus()`の直前に呼ぶ
#[cfg(windows)]
pub fn take() {
    use windows_sys::Win32::{
        System::Threading::GetCurrentProcessId,
        UI::WindowsAndMessaging::{
            GetForegroundWindow, GetWindowThreadProcessId, SetForegroundWindow,
        },
    };

    // SAFETY: ウィンドウの持ち主を調べ、前面化を頼むだけ
    unsafe {
        let foreground = GetForegroundWindow();
        let mut foreground_pid = 0u32;
        if !foreground.is_null() {
            GetWindowThreadProcessId(foreground, &mut foreground_pid);
        }
        if foreground_pid == GetCurrentProcessId() {
            return;
        }
        let Some(target) = frontmost_own_window() else {
            return;
        };
        if SetForegroundWindow(target) != 0 {
            return;
        }
        send_alt(false);
        SetForegroundWindow(target);
        send_alt(true);
    }
}

#[cfg(not(windows))]
pub fn take() {}

/// Altキーの押し下げ・離しを合成する
#[cfg(windows)]
fn send_alt(up: bool) {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP,
        SendInput, VK_MENU,
    };
    let input = INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VK_MENU,
                wScan: 0,
                dwFlags: KEYEVENTF_EXTENDEDKEY | if up { KEYEVENTF_KEYUP } else { 0 },
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    // SAFETY: 1件のキー入力を渡すだけ
    unsafe {
        SendInput(1, &input, size_of::<INPUT>() as i32);
    }
}

/// このプロセスの見えているトップレベルウィンドウ（持ち主のいないもの）のうち、いちばん手前のもの
#[cfg(windows)]
fn frontmost_own_window() -> Option<windows_sys::Win32::Foundation::HWND> {
    use windows_sys::Win32::{
        Foundation::{HWND, LPARAM},
        System::Threading::GetCurrentProcessId,
        UI::WindowsAndMessaging::{
            EnumWindows, GW_OWNER, GetWindow, GetWindowThreadProcessId, IsWindowVisible,
        },
    };

    unsafe extern "system" fn visit(hwnd: HWND, found: LPARAM) -> windows_sys::core::BOOL {
        let mut pid = 0u32;
        // SAFETY: 列挙で受け取ったウィンドウを調べるだけ。`found`は下の`found`を指す
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == GetCurrentProcessId()
                && IsWindowVisible(hwnd) != 0
                && GetWindow(hwnd, GW_OWNER).is_null()
            {
                *(found as *mut HWND) = hwnd;
                return 0;
            }
        }
        1
    }

    let mut found: HWND = core::ptr::null_mut();
    // SAFETY: EnumWindowsは手前から順に列挙する。見つけたら列挙を止める
    unsafe {
        EnumWindows(Some(visit), &mut found as *mut HWND as LPARAM);
    }
    (!found.is_null()).then_some(found)
}
