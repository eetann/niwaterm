//! WSLディストロからアプリへ繋ぐためのTCPブリッジの、listenするアドレス。
//!
//! WSLディストロ内からはWindows側のunix domain socketへ接続できない（DrvFs越しには
//! ソケットとして扱えず、Linux側からはただの空のregular fileに見える）ため、Windows限定でTCPも受ける。
//! WSL2のネットワークモードによってWSL側からWindowsホストへ届く経路が変わるので、両モード分をlistenする。
//!
//! - `127.0.0.1`: ミラーモード（`.wslconfig`の`networkingMode=mirrored`）用。WSLからの接続は
//!   Windowsホストのループバックに届く
//! - WSL用のHyper-V仮想アダプタ（"vEthernet (WSL)"等、名前に"WSL"を含むもの）のIPv4: NATモード用
//!
//! どちらもLAN上の他端末からは届かない。0.0.0.0はLAN全体へ露出するため使わない。
//! ポート番号は固定しない（docs/known-issues/wsl-mirrored-mode-breaks-tcp-bridge.md）。

use std::net::Ipv4Addr;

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
