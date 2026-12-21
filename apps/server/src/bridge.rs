//! WSLディストロからサーバーへ繋ぐためのTCPブリッジ。
//!
//! WSLディストロ内からはWindows側のunix domain socketへ接続できない（DrvFs越しには
//! ソケットとして扱えず、Linux側からはただの空のregular fileに見える）ため、WindowsではTCPも受ける。
//! 実ポートは状態ディレクトリの`bridge-port`へ書き、WSLのCLI（apps/cli/src/ipc-client.ts）はそれを読む。
//! ソケットと違いただのファイルなので、DrvFs越しでもWSLから読める。
//! WSL2のネットワークモードによってWSL側からWindowsホストへ届く経路が変わるので、両モード分をlistenする。
//!
//! - `127.0.0.1`: ミラーモード（`.wslconfig`の`networkingMode=mirrored`）用。WSLからの接続は
//!   Windowsホストのループバックに届く
//! - WSL用のHyper-V仮想アダプタ（"vEthernet (WSL)"等、名前に"WSL"を含むもの）のIPv4: NATモード用
//!
//! どちらもLAN上の他端末からは届かない。0.0.0.0はLAN全体へ露出するため使わない。
//! ポート番号は固定しない（docs/known-issues/wsl-mirrored-mode-breaks-tcp-bridge.md）。
//!
//! Windowsのループバックには同じPCの別のユーザー・別のプロセスも繋げるので、起動のたびに作るトークンを
//! helloの認証に求める。トークンは状態ディレクトリ（そのユーザーしか読めない）の`bridge-token`へ書き、
//! タブのシェルには環境変数でも渡す。

use std::{
    net::{Ipv4Addr, SocketAddrV4, TcpListener},
    path::{Path, PathBuf},
};

/// 実ポートを書くファイルの名前（状態ディレクトリの中）。apps/cli/src/ipc-client.tsと揃える
pub const PORT_FILE: &str = "bridge-port";

/// トークンを書くファイルの名前（状態ディレクトリの中）。apps/cli/src/ipc-client.tsと揃える
pub const TOKEN_FILE: &str = "bridge-token";

/// 推測されないトークン（32バイトの乱数の16進）
pub fn new_token() -> Result<String, getrandom::Error> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// 長さ以外の情報を、比べるのにかかる時間から漏らさずに比べる
pub fn token_matches(expected: &str, given: &str) -> bool {
    let (a, b) = (expected.as_bytes(), given.as_bytes());
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// 名前がWSL用の仮想アダプタらしいか（大文字小文字は問わない）
pub fn is_wsl_adapter(name: &str) -> bool {
    name.to_ascii_lowercase().contains("wsl")
}

/// listenするアドレス。先頭はループバック
pub fn bind_addresses() -> Vec<Ipv4Addr> {
    let mut addresses = vec![Ipv4Addr::LOCALHOST];
    for (name, ip) in adapter_ipv4s() {
        if is_wsl_adapter(&name) && !ip.is_loopback() && !addresses.contains(&ip) {
            addresses.push(ip);
        }
    }
    addresses
}

/// アダプタの表示名（Nodeの`os.networkInterfaces()`のキーと同じ）とIPv4アドレス
#[cfg(windows)]
fn adapter_ipv4s() -> Vec<(String, Ipv4Addr)> {
    use windows_sys::Win32::{
        Foundation::{ERROR_BUFFER_OVERFLOW, NO_ERROR},
        NetworkManagement::IpHelper::{
            GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER, GAA_FLAG_SKIP_MULTICAST,
            GetAdaptersAddresses, IP_ADAPTER_ADDRESSES_LH,
        },
        Networking::WinSock::{AF_INET, SOCKADDR_IN},
    };

    let flags = GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER;
    let mut size: u32 = 16 * 1024;
    // u64で確保してIP_ADAPTER_ADDRESSES_LHの整列を満たす
    let mut buf: Vec<u64> = Vec::new();
    for _ in 0..3 {
        buf = vec![0; (size as usize).div_ceil(8)];
        let ret = unsafe {
            GetAdaptersAddresses(
                u32::from(AF_INET),
                flags,
                std::ptr::null(),
                buf.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>(),
                &mut size,
            )
        };
        if ret == NO_ERROR {
            break;
        }
        if ret != ERROR_BUFFER_OVERFLOW {
            return Vec::new();
        }
        buf.clear();
    }
    if buf.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut adapter = buf.as_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
    while let Some(a) = unsafe { adapter.as_ref() } {
        let name = unsafe { wide_to_string(a.FriendlyName) };
        let mut unicast = a.FirstUnicastAddress;
        while let Some(u) = unsafe { unicast.as_ref() } {
            let sa = u.Address.lpSockaddr;
            if let Some(family) = unsafe { sa.as_ref() }.map(|s| s.sa_family)
                && family == AF_INET
            {
                let sin = unsafe { &*sa.cast::<SOCKADDR_IN>() };
                let octets: [u8; 4] = unsafe { std::mem::transmute(sin.sin_addr) };
                out.push((name.clone(), Ipv4Addr::from(octets)));
            }
            unicast = u.Next;
        }
        adapter = a.Next;
    }
    out
}

#[cfg(windows)]
unsafe fn wide_to_string(p: *const u16) -> String {
    if p.is_null() {
        return String::new();
    }
    let mut len = 0;
    while unsafe { *p.add(len) } != 0 {
        len += 1;
    }
    String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(p, len) })
}

#[cfg(not(windows))]
fn adapter_ipv4s() -> Vec<(String, Ipv4Addr)> {
    Vec::new()
}

/// 待ち受けを始めたTCPブリッジ。捨てると`bridge-port`・`bridge-token`のファイルを消す
pub struct Bridge {
    pub port: u16,
    /// helloの認証に求めるトークン
    pub token: String,
    pub listeners: Vec<TcpListener>,
    files: Vec<PathBuf>,
}

impl Drop for Bridge {
    fn drop(&mut self) {
        for file in &self.files {
            let _ = std::fs::remove_file(file);
        }
    }
}

/// そのユーザーだけが読み書きできるファイルとして書く。Windowsでは状態ディレクトリ（%APPDATA%の下）の
/// 権限を引き継ぐ
fn write_private(file: &Path, contents: &str) -> std::io::Result<()> {
    // 状態ディレクトリは初めて起動したときには無い
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    std::io::Write::write_all(&mut options.open(file)?, contents.as_bytes())
}

/// [`bind_addresses`]で待ち受け、トークンを`state_dir`の[`TOKEN_FILE`]へ、実ポートを[`PORT_FILE`]へ書く。
/// 1つ目でOSにポートを割り当てさせ、2つ目以降は同じ番号を別アドレスで使う（CLIが1つのポート番号だけを見れば済むように）。
/// 待ち受けの成否は`log`へ残す（WSLから繋がらない原因を追えるように）。1つも待ち受けられなければNone
pub fn listen(state_dir: Option<&Path>, log: &mut impl FnMut(String)) -> Option<Bridge> {
    let port_file = state_dir.map(|d| d.join(PORT_FILE));
    let token_file = state_dir.map(|d| d.join(TOKEN_FILE));
    // 前のサーバーのポートが残っていると、CLIが別のプロセスが掴んだかもしれないポートへ繋ぐ
    for file in port_file.iter().chain(&token_file) {
        let _ = std::fs::remove_file(file);
    }
    let token = match new_token() {
        Ok(t) => t,
        Err(e) => {
            log(format!("cannot make a wsl bridge token: {e}"));
            return None;
        }
    };
    let mut port = 0;
    let mut listeners = Vec::new();
    for ip in bind_addresses() {
        match TcpListener::bind(SocketAddrV4::new(ip, port)) {
            Ok(l) => {
                port = l.local_addr().map(|a| a.port()).unwrap_or(port);
                log(format!("wsl bridge listening on {ip}:{port}"));
                listeners.push(l);
            }
            Err(e) => log(format!("cannot listen wsl bridge on {ip}: {e}")),
        }
    }
    if listeners.is_empty() {
        return None;
    }
    // CLIはポートを見つけてからトークンを読むので、トークンを先に書く
    let mut files = Vec::new();
    for (file, contents) in [(&token_file, token.clone()), (&port_file, port.to_string())] {
        let Some(file) = file else { continue };
        match write_private(file, &contents) {
            Ok(()) => files.push(file.clone()),
            Err(e) => log(format!("cannot write {}: {e}", file.display())),
        }
    }
    Some(Bridge {
        port,
        token,
        listeners,
        files,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_differ_each_time() {
        let a = new_token().unwrap();
        assert_eq!(a.len(), 64);
        assert_ne!(a, new_token().unwrap());
    }

    #[test]
    fn token_matches_only_the_same_string() {
        assert!(token_matches("abc", "abc"));
        assert!(!token_matches("abc", "abd"));
        assert!(!token_matches("abc", "ab"));
        assert!(!token_matches("abc", ""));
    }
}
