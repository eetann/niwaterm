//! WindowsのPTY。同梱した新しいConPTY（conpty.dll＋OpenConsole.exe）で疑似コンソールを作る（ADR 0009）。
//! OS標準のConPTYは子の出力を描き直して流すため、OSC 133の位置ずれやAPC（kittyの画像）の欠落が起きる。
//! conpty.dllはこのプロセスへ直接読み込む。Electrobun版が中継exe（src/native/conptyrelay.c）を挟むのは、
//! Bun Worker内でネイティブのスレッドからのコールバックが発火しないことがあるためで、Rustには当てはまらない

use super::{EventSink, PtyCommand, PtySize, Spawned, finish, spawn_reader};
use std::ffi::{OsStr, c_void};
use std::fs::File;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use windows_sys::Win32::Foundation::{HANDLE, HMODULE};
use windows_sys::Win32::System::Console::{COORD, HPCON};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject,
};
use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
use windows_sys::Win32::System::Pipes::CreatePipe;
use windows_sys::Win32::System::Threading::{
    CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT, CreateProcessW, DeleteProcThreadAttributeList,
    EXTENDED_STARTUPINFO_PRESENT, GetExitCodeProcess, INFINITE, InitializeProcThreadAttributeList,
    LPPROC_THREAD_ATTRIBUTE_LIST, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, PROCESS_INFORMATION,
    ResumeThread, STARTF_USESTDHANDLES, STARTUPINFOEXW, TerminateProcess,
    UpdateProcThreadAttribute, WaitForSingleObject,
};

type CreateFn = unsafe extern "system" fn(COORD, HANDLE, HANDLE, u32, *mut HPCON) -> i32;
type ResizeFn = unsafe extern "system" fn(HPCON, COORD) -> i32;
type CloseFn = unsafe extern "system" fn(HPCON);
/// `GetProcAddress`が返す、シグネチャを持たない関数ポインタ
type RawProc = unsafe extern "system" fn() -> isize;

/// 使っているConPTYの出どころ
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ConptySource {
    /// 同梱したconpty.dll。値はconpty.dll・OpenConsole.exeのあるディレクトリ
    Bundled(PathBuf),
    /// OS標準（kernel32）。同梱物が見つからないとき
    System,
}

struct Api {
    create: CreateFn,
    resize: ResizeFn,
    close: CloseFn,
    source: ConptySource,
}

fn api() -> io::Result<&'static Api> {
    static API: OnceLock<Result<Api, String>> = OnceLock::new();
    API.get_or_init(load_api)
        .as_ref()
        .map_err(|e| io::Error::other(e.clone()))
}

/// 使うConPTYの出どころ。読み込めないときはエラー
pub fn conpty_source() -> io::Result<ConptySource> {
    api().map(|a| a.source.clone())
}

/// conpty.dll・OpenConsole.exeを探す場所。パッケージ版は実行ファイルの隣に置く。
/// 開発中（`nsh run`・`cargo test`）は`mise run build:native`が取得するvendor/を見る
fn bundled_dir_candidates() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
    {
        dirs.push(dir);
    }
    #[cfg(debug_assertions)]
    dirs.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../vendor/libghostty/bin"));
    dirs
}

fn load_api() -> Result<Api, String> {
    let bundled = bundled_dir_candidates()
        .into_iter()
        .find(|dir| dir.join("conpty.dll").is_file() && dir.join("OpenConsole.exe").is_file());
    if let Some(dir) = bundled {
        // conpty.dllは自分の隣のOpenConsole.exeを起動する
        match load_from(&dir.join("conpty.dll"), "Conpty") {
            Ok((create, resize, close)) => {
                return Ok(Api {
                    create,
                    resize,
                    close,
                    source: ConptySource::Bundled(dir),
                });
            }
            Err(e) => eprintln!("[pty] failed to load the bundled conpty.dll: {e}"),
        }
    } else {
        eprintln!("[pty] bundled conpty.dll not found, using the system ConPTY");
    }
    let (create, resize, close) = load_from(Path::new("kernel32.dll"), "")?;
    Ok(Api {
        create,
        resize,
        close,
        source: ConptySource::System,
    })
}

/// conpty.dllは`ConptyCreatePseudoConsole`、kernel32は`CreatePseudoConsole`の名前で公開している
fn load_from(path: &Path, prefix: &str) -> Result<(CreateFn, ResizeFn, CloseFn), String> {
    let module: HMODULE = unsafe { LoadLibraryW(wide(path.as_os_str()).as_ptr()) };
    if module.is_null() {
        return Err(format!(
            "LoadLibrary({}) failed: {}",
            path.display(),
            io::Error::last_os_error()
        ));
    }
    let symbol = |name: &str| {
        let cname = format!("{prefix}{name}\0");
        unsafe { GetProcAddress(module, cname.as_ptr()) }
            .ok_or_else(|| format!("{} lacks {prefix}{name}", path.display()))
    };
    unsafe {
        Ok((
            std::mem::transmute::<RawProc, CreateFn>(symbol("CreatePseudoConsole")?),
            std::mem::transmute::<RawProc, ResizeFn>(symbol("ResizePseudoConsole")?),
            std::mem::transmute::<RawProc, CloseFn>(symbol("ClosePseudoConsole")?),
        ))
    }
}

fn wide(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(Some(0)).collect()
}

fn coord(size: PtySize) -> COORD {
    COORD {
        X: size.cols.min(i16::MAX as u16) as i16,
        Y: size.rows.min(i16::MAX as u16) as i16,
    }
}

fn pipe() -> io::Result<(OwnedHandle, OwnedHandle)> {
    let mut read: HANDLE = std::ptr::null_mut();
    let mut write: HANDLE = std::ptr::null_mut();
    if unsafe { CreatePipe(&mut read, &mut write, std::ptr::null(), 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe {
        (
            OwnedHandle::from_raw_handle(read),
            OwnedHandle::from_raw_handle(write),
        )
    })
}

/// 疑似コンソール。終了待ちスレッドが閉じたらNoneにする
type Console = Arc<Mutex<Option<HPCON>>>;

fn close_console(console: &Console, api: &Api) {
    let taken = console.lock().unwrap_or_else(|e| e.into_inner()).take();
    if let Some(hpc) = taken {
        unsafe { (api.close)(hpc) };
    }
}

pub struct Handle {
    console: Console,
    job: Arc<OwnedHandle>,
}

pub(super) fn spawn(command: &PtyCommand, cwd: &Path, sink: EventSink) -> io::Result<Spawned> {
    let api = api()?;
    let (in_read, in_write) = pipe()?;
    let (out_read, out_write) = pipe()?;
    let mut hpc: HPCON = 0;
    let hr = unsafe {
        (api.create)(
            coord(command.size),
            in_read.as_raw_handle(),
            out_write.as_raw_handle(),
            0,
            &mut hpc,
        )
    };
    if hr < 0 {
        return Err(io::Error::other(format!(
            "CreatePseudoConsole failed: HRESULT {hr:#010x}"
        )));
    }
    // 疑似コンソールへ渡した側は閉じる。残すと子が終わっても出力パイプのEOFが来ない
    drop(in_read);
    drop(out_write);
    let console: Console = Arc::new(Mutex::new(Some(hpc)));

    let child = match create_process(command, cwd, hpc) {
        Ok(child) => child,
        Err(e) => {
            // 読まれない出力で閉じる処理が詰まらないよう、読み取り側を先に閉じる
            drop(out_read);
            close_console(&console, api);
            return Err(e);
        }
    };

    let reader_done = spawn_reader(File::from(out_read), sink.clone());
    {
        let console = console.clone();
        let process = child.process;
        std::thread::Builder::new()
            .name("pty-wait".into())
            .spawn(move || {
                let mut code = 1u32;
                unsafe {
                    WaitForSingleObject(process.as_raw_handle(), INFINITE);
                    GetExitCodeProcess(process.as_raw_handle(), &mut code);
                }
                // 疑似コンソールを閉じると、OpenConsole.exeが残りの出力を流しきってから出力パイプが閉じる
                close_console(&console, api);
                finish(&sink, &reader_done, Some(code as i32));
            })?;
    }

    Ok(Spawned {
        pid: child.pid,
        writer: File::from(in_write),
        handle: Handle {
            console,
            job: Arc::new(child.job),
        },
    })
}

struct Child {
    process: OwnedHandle,
    pid: u32,
    job: OwnedHandle,
}

/// どう終わっても（niwatermの異常終了を含む）シェルと孫を残さないため、Jobに入れる。
/// Jobのハンドルが全部閉じると中のプロセスも終わる
fn create_job() -> io::Result<OwnedHandle> {
    let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    if job.is_null() {
        return Err(io::Error::last_os_error());
    }
    let job = unsafe { OwnedHandle::from_raw_handle(job) };
    let mut limit: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
    limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    let ok = unsafe {
        SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            &limit as *const _ as *const c_void,
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(job)
}

/// 疑似コンソールにつないで起動する。子は疑似コンソールへ接続されるので、コンソールウィンドウは出ない
/// （docs/known-issues/windows-spawn-console-window-steals-focus.mdはPTYを経由しない起動の話）
fn create_process(command: &PtyCommand, cwd: &Path, hpc: HPCON) -> io::Result<Child> {
    let job = create_job()?;

    let mut attr_size = 0usize;
    unsafe { InitializeProcThreadAttributeList(std::ptr::null_mut(), 1, 0, &mut attr_size) };
    let mut attr_buf = vec![0u64; attr_size.div_ceil(8)];
    let attrs = attr_buf.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST;
    if unsafe { InitializeProcThreadAttributeList(attrs, 1, 0, &mut attr_size) } == 0 {
        return Err(io::Error::last_os_error());
    }
    struct AttrList(LPPROC_THREAD_ATTRIBUTE_LIST);
    impl Drop for AttrList {
        fn drop(&mut self) {
            unsafe { DeleteProcThreadAttributeList(self.0) };
        }
    }
    let _attrs_guard = AttrList(attrs);
    // 疑似コンソールの属性はHPCONの値そのものを渡す（ポインタではない）
    if unsafe {
        UpdateProcThreadAttribute(
            attrs,
            0,
            PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
            hpc as *const c_void,
            size_of::<HPCON>(),
            std::ptr::null_mut(),
            std::ptr::null(),
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }

    let mut si: STARTUPINFOEXW = unsafe { std::mem::zeroed() };
    si.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    // 標準ハンドルを継承させない。継承すると子は疑似コンソールではなく親の標準出力へ直接書く
    si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    si.lpAttributeList = attrs;

    let mut cmdline = command_line(&command.argv)?;
    let env_block = environment_block(&command.env);
    let cwd = wide(cwd.as_os_str());
    let mut pi: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
    // Jobへ入れてから動かすため、止めた状態で作る。動き出してから入れると、その間に起動した孫がJobから漏れる
    let ok = unsafe {
        CreateProcessW(
            std::ptr::null(),
            cmdline.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED,
            env_block.as_ptr() as *const c_void,
            cwd.as_ptr(),
            &si.StartupInfo,
            &mut pi,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    let process = unsafe { OwnedHandle::from_raw_handle(pi.hProcess) };
    let thread = unsafe { OwnedHandle::from_raw_handle(pi.hThread) };
    if unsafe { AssignProcessToJobObject(job.as_raw_handle(), process.as_raw_handle()) } == 0 {
        let err = io::Error::last_os_error();
        unsafe { TerminateProcess(process.as_raw_handle(), 1) };
        return Err(err);
    }
    unsafe { ResumeThread(thread.as_raw_handle()) };
    Ok(Child {
        process,
        pid: pi.dwProcessId,
        job,
    })
}

impl Handle {
    pub(super) fn resize(&self, size: PtySize) -> io::Result<()> {
        let api = api()?;
        let console = self.console.lock().unwrap_or_else(|e| e.into_inner());
        let Some(hpc) = *console else {
            return Ok(());
        };
        let hr = unsafe { (api.resize)(hpc, coord(size)) };
        if hr < 0 {
            return Err(io::Error::other(format!(
                "ResizePseudoConsole failed: HRESULT {hr:#010x}"
            )));
        }
        Ok(())
    }

    /// シェルと、シェルから起動した孫（wsl.exe等）をまとめて終わらせる。疑似コンソールは
    /// 終了待ちスレッドが閉じる
    pub(super) fn kill(&self) {
        unsafe { TerminateJobObject(self.job.as_raw_handle(), 1) };
    }
}

/// argvをCreateProcessWのコマンドライン1つへ連結する。CommandLineToArgvW（MSVCランタイム）の
/// 規則で元の引数へ戻るよう、空白・タブ・改行・`"`を含む引数（と空の引数）だけをクォートし、
/// `"`の直前と末尾のバックスラッシュは倍にする
fn command_line(argv: &[String]) -> io::Result<Vec<u16>> {
    let mut line = String::new();
    for arg in argv {
        if !line.is_empty() {
            line.push(' ');
        }
        quote_arg(&mut line, arg);
    }
    if line.contains('\0') {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "command line contains NUL",
        ));
    }
    let wide: Vec<u16> = line.encode_utf16().chain(Some(0)).collect();
    // CreateProcessWのコマンドラインの上限（終端を含む）
    if wide.len() > 32768 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "command line too long",
        ));
    }
    Ok(wide)
}

fn quote_arg(out: &mut String, arg: &str) {
    if !arg.is_empty() && !arg.contains([' ', '\t', '\n', '\x0b', '"']) {
        out.push_str(arg);
        return;
    }
    out.push('"');
    let mut backslashes = 0usize;
    for c in arg.chars() {
        match c {
            '\\' => backslashes += 1,
            '"' => {
                out.extend(std::iter::repeat_n('\\', backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            _ => {
                out.extend(std::iter::repeat_n('\\', backslashes));
                out.push(c);
                backslashes = 0;
            }
        }
    }
    out.extend(std::iter::repeat_n('\\', backslashes * 2));
    out.push('"');
}

/// CreateProcessWへ渡す環境変数ブロック（`名前=値\0`の並び＋終端の`\0`）。
/// Windowsは名前の大文字小文字を区別せず並べた順を前提にするため、その順に並べる
fn environment_block(env: &[(std::ffi::OsString, std::ffi::OsString)]) -> Vec<u16> {
    let mut entries: Vec<(Vec<u16>, &std::ffi::OsString, &std::ffi::OsString)> = env
        .iter()
        .filter(|(k, _)| !k.is_empty())
        .map(|(k, v)| {
            (
                k.to_string_lossy().to_uppercase().encode_utf16().collect(),
                k,
                v,
            )
        })
        .collect();
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    let mut block = Vec::new();
    for (_, k, v) in entries {
        block.extend(k.encode_wide());
        block.push('=' as u16);
        block.extend(v.encode_wide());
        block.push(0);
    }
    if block.is_empty() {
        block.push(0);
    }
    block.push(0);
    block
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(argv: &[&str]) -> String {
        let argv: Vec<String> = argv.iter().map(|s| (*s).to_owned()).collect();
        let wide = command_line(&argv).unwrap();
        String::from_utf16(&wide[..wide.len() - 1]).unwrap()
    }

    #[test]
    fn quotes_only_args_that_need_it() {
        assert_eq!(line(&["wsl.exe", "-d", "Ubuntu"]), "wsl.exe -d Ubuntu");
        assert_eq!(
            line(&[r"C:\Program Files\pwsh.exe", ""]),
            r#""C:\Program Files\pwsh.exe" """#
        );
    }

    #[test]
    fn escapes_quotes_and_trailing_backslashes() {
        assert_eq!(line(&[r#"say "hi""#]), r#""say \"hi\"""#);
        assert_eq!(line(&[r"a b\"]), r#""a b\\""#);
        assert_eq!(line(&[r#"a\"b c"#]), r#""a\\\"b c""#);
        assert_eq!(line(&[r"C:\dir\x"]), r"C:\dir\x");
    }

    #[test]
    fn environment_block_is_sorted_case_insensitively() {
        let env = vec![("b".into(), "2".into()), ("A".into(), "1".into())];
        let block = environment_block(&env);
        assert_eq!(String::from_utf16(&block).unwrap(), "A=1\0b=2\0\0");
        assert_eq!(environment_block(&[]), [0, 0]);
    }
}
