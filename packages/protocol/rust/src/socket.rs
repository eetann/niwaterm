//! クライアントを待ち受けるunix domain socket。macOSはstd、WindowsはWinsockのAF_UNIX
//! （stdに無いため直接呼ぶ）。WSLのディストロからはWindowsのunix domain socketへ繋げないので、
//! サーバーはTCPでも受け、受けた接続も同じ[`Stream`]として扱う。
//!
//! 1つの接続を読み取りのスレッドと書き込みのスレッドで分けて使うため、[`Stream::try_clone`]で
//! 同じソケットを2つ持てるようにしている。

use std::{
    io::{self, Read, Write},
    net::TcpStream,
    path::Path,
};

pub struct Listener {
    #[cfg(unix)]
    inner: std::os::unix::net::UnixListener,
    #[cfg(windows)]
    inner: win::UnixSocket,
}

impl Listener {
    /// `path`で待ち受ける。前のサーバーが残したソケットのファイルは片付けるが、
    /// まだ応答するサーバーが居るときは奪わずに`AddrInUse`を返す
    pub fn bind(path: &Path) -> io::Result<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        if path.exists() {
            if Stream::connect(path).is_ok() {
                return Err(io::Error::new(
                    io::ErrorKind::AddrInUse,
                    format!("another server is listening on {}", path.display()),
                ));
            }
            std::fs::remove_file(path)?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let inner = std::os::unix::net::UnixListener::bind(path)?;
            // 繋げばシェルを操作できるので、ほかのユーザーには繋がせない
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
            Ok(Self { inner })
        }
        #[cfg(windows)]
        {
            win::UnixSocket::bind(path).map(|inner| Self { inner })
        }
    }

    pub fn accept(&self) -> io::Result<Stream> {
        #[cfg(unix)]
        {
            self.inner.accept().map(|(s, _)| Stream {
                inner: Inner::Unix(s),
            })
        }
        #[cfg(windows)]
        {
            self.inner.accept().map(|s| Stream {
                inner: Inner::Unix(std::sync::Arc::new(s)),
            })
        }
    }
}

/// 1つの接続。unix domain socketか、WSLから繋ぐためのTCP（サーバーのブリッジ）
pub struct Stream {
    inner: Inner,
}

enum Inner {
    #[cfg(unix)]
    Unix(std::os::unix::net::UnixStream),
    #[cfg(windows)]
    Unix(std::sync::Arc<win::UnixSocket>),
    Tcp(TcpStream),
}

impl From<TcpStream> for Stream {
    fn from(stream: TcpStream) -> Self {
        // 制御の呼び出しは小さなフレームを1つずつ送るので、溜めずにすぐ流す
        let _ = stream.set_nodelay(true);
        Self {
            inner: Inner::Tcp(stream),
        }
    }
}

impl Stream {
    pub fn connect(path: &Path) -> io::Result<Self> {
        #[cfg(unix)]
        {
            std::os::unix::net::UnixStream::connect(path).map(|s| Self {
                inner: Inner::Unix(s),
            })
        }
        #[cfg(windows)]
        {
            win::UnixSocket::connect(path).map(|s| Self {
                inner: Inner::Unix(std::sync::Arc::new(s)),
            })
        }
    }

    /// 同じソケットをもう1つ持つ。読み取りと書き込みを別々のスレッドで使うため
    pub fn try_clone(&self) -> io::Result<Self> {
        let inner = match &self.inner {
            #[cfg(unix)]
            Inner::Unix(s) => Inner::Unix(s.try_clone()?),
            #[cfg(windows)]
            Inner::Unix(s) => Inner::Unix(s.clone()),
            Inner::Tcp(s) => Inner::Tcp(s.try_clone()?),
        };
        Ok(Self { inner })
    }

    /// 送受信を止める。もう一方のスレッドで待っている読み取りも終わる
    pub fn shutdown(&self) {
        match &self.inner {
            #[cfg(unix)]
            Inner::Unix(s) => {
                let _ = s.shutdown(std::net::Shutdown::Both);
            }
            #[cfg(windows)]
            Inner::Unix(s) => s.shutdown(),
            Inner::Tcp(s) => {
                let _ = s.shutdown(std::net::Shutdown::Both);
            }
        }
    }
}

impl Read for Stream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match &mut self.inner {
            #[cfg(unix)]
            Inner::Unix(s) => s.read(buf),
            #[cfg(windows)]
            Inner::Unix(s) => s.recv(buf),
            Inner::Tcp(s) => s.read(buf),
        }
    }
}

impl Write for Stream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        match &mut self.inner {
            #[cfg(unix)]
            Inner::Unix(s) => s.write(buf),
            #[cfg(windows)]
            Inner::Unix(s) => s.send(buf),
            Inner::Tcp(s) => s.write(buf),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(windows)]
mod win {
    use std::{io, path::Path, sync::Once};

    use windows_sys::Win32::Foundation::{HANDLE, HANDLE_FLAG_INHERIT, SetHandleInformation};
    use windows_sys::Win32::Networking::WinSock::{
        AF_UNIX, INVALID_SOCKET, SD_BOTH, SOCK_STREAM, SOCKADDR, SOCKADDR_UN, SOCKET, SOCKET_ERROR,
        WSA_FLAG_NO_HANDLE_INHERIT, WSA_FLAG_OVERLAPPED, WSADATA, WSAGetLastError, WSASocketW,
        WSAStartup, accept, bind, closesocket, connect, listen, recv, send, shutdown,
    };

    fn startup() {
        static ONCE: Once = Once::new();
        ONCE.call_once(|| {
            let mut data: WSADATA = unsafe { std::mem::zeroed() };
            unsafe { WSAStartup(0x202, &mut data) };
        });
    }

    fn last_error() -> io::Error {
        io::Error::from_raw_os_error(unsafe { WSAGetLastError() })
    }

    fn address(path: &Path) -> io::Result<SOCKADDR_UN> {
        let bytes = path.to_string_lossy().into_owned().into_bytes();
        let mut addr = SOCKADDR_UN {
            sun_family: AF_UNIX,
            sun_path: [0; 108],
        };
        // 末尾のNULを残すため107バイトまで
        if bytes.len() >= addr.sun_path.len() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("socket path is too long: {}", path.display()),
            ));
        }
        for (dst, src) in addr.sun_path.iter_mut().zip(bytes) {
            *dst = src as i8;
        }
        Ok(addr)
    }

    /// WinsockのAF_UNIXソケット。待ち受けにも、受けた接続にも使う
    pub struct UnixSocket(SOCKET);

    // SOCKETはプロセス内のどのスレッドからでも使える。送信と受信を別々のスレッドから同時に呼べるのは
    // WSA_FLAG_OVERLAPPEDで作ったときだけ（open()）
    unsafe impl Send for UnixSocket {}
    unsafe impl Sync for UnixSocket {}

    impl Drop for UnixSocket {
        fn drop(&mut self) {
            unsafe { closesocket(self.0) };
        }
    }

    impl UnixSocket {
        fn open() -> io::Result<Self> {
            startup();
            // シェルなどの子プロセスへ受け継がせない。受け継がれると、こちらが閉じても
            // 子が終わるまで接続が切れない。
            // WSA_FLAG_OVERLAPPEDを付けないソケットは同期I/Oのファイルオブジェクトになり、同じソケットへの
            // I/Oが直列化される。読み取りのスレッドがrecvで待つ間、書き込みのスレッドのsendが止まるため付ける
            // （overlapped構造体を渡さないrecv・sendはこれまでどおり完了まで待つ）
            let s = unsafe {
                WSASocketW(
                    i32::from(AF_UNIX),
                    SOCK_STREAM,
                    0,
                    std::ptr::null(),
                    0,
                    WSA_FLAG_NO_HANDLE_INHERIT | WSA_FLAG_OVERLAPPED,
                )
            };
            if s == INVALID_SOCKET {
                return Err(last_error());
            }
            Ok(Self(s))
        }

        pub fn bind(path: &Path) -> io::Result<Self> {
            let addr = address(path)?;
            let s = Self::open()?;
            let len = std::mem::size_of::<SOCKADDR_UN>() as i32;
            if unsafe { bind(s.0, (&raw const addr).cast::<SOCKADDR>(), len) } == SOCKET_ERROR {
                return Err(last_error());
            }
            if unsafe { listen(s.0, 64) } == SOCKET_ERROR {
                return Err(last_error());
            }
            Ok(s)
        }

        pub fn connect(path: &Path) -> io::Result<Self> {
            let addr = address(path)?;
            let s = Self::open()?;
            let len = std::mem::size_of::<SOCKADDR_UN>() as i32;
            if unsafe { connect(s.0, (&raw const addr).cast::<SOCKADDR>(), len) } == SOCKET_ERROR {
                return Err(last_error());
            }
            Ok(s)
        }

        pub fn accept(&self) -> io::Result<Self> {
            let s = unsafe { accept(self.0, std::ptr::null_mut(), std::ptr::null_mut()) };
            if s == INVALID_SOCKET {
                return Err(last_error());
            }
            // 受けた接続も、open()の待ち受けと同じく子プロセスへ受け継がせない
            unsafe { SetHandleInformation(s as HANDLE, HANDLE_FLAG_INHERIT, 0) };
            Ok(Self(s))
        }

        pub fn recv(&self, buf: &mut [u8]) -> io::Result<usize> {
            let len = buf.len().min(i32::MAX as usize) as i32;
            let n = unsafe { recv(self.0, buf.as_mut_ptr(), len, 0) };
            if n == SOCKET_ERROR {
                return Err(last_error());
            }
            Ok(n as usize)
        }

        pub fn send(&self, buf: &[u8]) -> io::Result<usize> {
            let len = buf.len().min(i32::MAX as usize) as i32;
            let n = unsafe { send(self.0, buf.as_ptr(), len, 0) };
            if n == SOCKET_ERROR {
                return Err(last_error());
            }
            Ok(n as usize)
        }

        pub fn shutdown(&self) {
            unsafe { shutdown(self.0, SD_BOTH) };
        }
    }
}
