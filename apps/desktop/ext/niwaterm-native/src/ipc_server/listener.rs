//! CLIの接続を受ける口。unix domain socket（macOSはstd、WindowsはWinsockのAF_UNIX）と、
//! WSLから繋ぐためのTCP。WindowsのAF_UNIXはstdに無いため、Winsockを直接呼ぶ。

use std::{
    io::{self, Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    path::Path,
};

/// 受けた1接続
pub trait Conn: Read + Write + Send {}
impl<T: Read + Write + Send> Conn for T {}

pub enum Listener {
    #[cfg(unix)]
    Unix(std::os::unix::net::UnixListener),
    #[cfg(windows)]
    Unix(win::UnixSocket),
    Tcp(TcpListener),
}

impl Listener {
    pub fn bind_unix(path: &Path) -> io::Result<Self> {
        #[cfg(unix)]
        {
            std::os::unix::net::UnixListener::bind(path).map(Self::Unix)
        }
        #[cfg(windows)]
        {
            win::UnixSocket::bind(path).map(Self::Unix)
        }
    }

    pub fn bind_tcp(addr: SocketAddr) -> io::Result<Self> {
        TcpListener::bind(addr).map(Self::Tcp)
    }

    pub fn accept(&self) -> io::Result<Box<dyn Conn>> {
        match self {
            Self::Unix(l) => Ok(Box::new(l.accept()?.0)),
            Self::Tcp(l) => {
                let (s, _) = l.accept()?;
                // 応答は書いたらすぐ閉じるので、小さな書き込みを溜めない
                let _ = s.set_nodelay(true);
                Ok(Box::new(s))
            }
        }
    }

    pub fn local_port(&self) -> Option<u16> {
        match self {
            Self::Tcp(l) => l.local_addr().ok().map(|a| a.port()),
            Self::Unix(_) => None,
        }
    }
}

/// 待ち受けを止めるため、自分へ繋いで`accept`を返らせる
pub fn wake(path: Option<&Path>, tcp: Option<SocketAddr>) {
    if let Some(addr) = tcp {
        let _ = TcpStream::connect_timeout(&addr, std::time::Duration::from_millis(500));
    }
    if let Some(path) = path {
        let _ = connect_unix(path);
    }
}

/// unix domain socketへ繋ぐ。前のプロセスが生きているかの確認と、待ち受けを止めるときに使う
pub fn connect_unix(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        std::os::unix::net::UnixStream::connect(path).map(drop)
    }
    #[cfg(windows)]
    {
        win::UnixSocket::connect(path).map(drop)
    }
}

#[cfg(windows)]
pub mod win {
    use std::{
        io::{self, Read, Write},
        path::Path,
        sync::Once,
    };

    use windows_sys::Win32::Foundation::{HANDLE, HANDLE_FLAG_INHERIT, SetHandleInformation};
    use windows_sys::Win32::Networking::WinSock::{
        AF_UNIX, INVALID_SOCKET, SOCK_STREAM, SOCKADDR, SOCKADDR_UN, SOCKET, SOCKET_ERROR,
        WSA_FLAG_NO_HANDLE_INHERIT, WSADATA, WSAGetLastError, WSASocketW, WSAStartup, accept, bind,
        closesocket, connect, listen, recv, send,
    };

    fn startup() {
        static ONCE: Once = Once::new();
        ONCE.call_once(|| {
            let mut data: WSADATA = unsafe { std::mem::zeroed() };
            // std::netも同じ初期化をするが、TCPより先にAF_UNIXを使うことがあるので自分でも呼ぶ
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

    // SOCKETはプロセス内のどのスレッドからでも使えるハンドル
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
            // タブのシェルなどの子プロセスへ受け継がせない。受け継がれると、こちらが閉じても
            // 子が終わるまで接続が切れず、CLIが応答の終わりを待ち続ける
            let s = unsafe {
                WSASocketW(
                    i32::from(AF_UNIX),
                    SOCK_STREAM,
                    0,
                    std::ptr::null(),
                    0,
                    WSA_FLAG_NO_HANDLE_INHERIT,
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

        pub fn accept(&self) -> io::Result<(Self, ())> {
            let s = unsafe { accept(self.0, std::ptr::null_mut(), std::ptr::null_mut()) };
            if s == INVALID_SOCKET {
                return Err(last_error());
            }
            // 受けた接続も、open()の待ち受けと同じく子プロセスへ受け継がせない
            unsafe { SetHandleInformation(s as HANDLE, HANDLE_FLAG_INHERIT, 0) };
            Ok((Self(s), ()))
        }
    }

    impl Read for UnixSocket {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let len = buf.len().min(i32::MAX as usize) as i32;
            let n = unsafe { recv(self.0, buf.as_mut_ptr(), len, 0) };
            if n == SOCKET_ERROR {
                return Err(last_error());
            }
            Ok(n as usize)
        }
    }

    impl Write for UnixSocket {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            let len = buf.len().min(i32::MAX as usize) as i32;
            let n = unsafe { send(self.0, buf.as_ptr(), len, 0) };
            if n == SOCKET_ERROR {
                return Err(last_error());
            }
            Ok(n as usize)
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
}
