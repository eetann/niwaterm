use std::{path::PathBuf, process::ExitCode};

use niwaterm_server::{
    SCRIPT,
    handshake::ServerInfo,
    server::{self, Options},
};

const USAGE: &str = "usage: niwaterm-server --socket <path>";

fn parse_args() -> Result<PathBuf, String> {
    let mut args = std::env::args().skip(1);
    let mut socket = None;
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--socket" => socket = args.next().map(PathBuf::from),
            "--version" => {
                println!("niwaterm-server {}", env!("CARGO_PKG_VERSION"));
                std::process::exit(0);
            }
            "--help" | "-h" => {
                println!("{USAGE}");
                std::process::exit(0);
            }
            other => return Err(format!("unknown argument: {other}\n{USAGE}")),
        }
    }
    // 既定の置き場所はサーバーの起動・停止の作りと一緒に決めるので、今は必ず指定させる
    socket.ok_or_else(|| format!("--socket is required\n{USAGE}"))
}

fn main() -> ExitCode {
    let socket = match parse_args() {
        Ok(s) => s,
        Err(e) => {
            eprintln!("{e}");
            return ExitCode::from(2);
        }
    };
    let vt = match niwaterm_term::vt::build_info() {
        Ok(info) => info.version,
        Err(e) => {
            eprintln!("[niwaterm-server] cannot load libghostty-vt: {e}");
            return ExitCode::FAILURE;
        }
    };
    let options = Options {
        socket: socket.clone(),
        info: ServerInfo {
            vt,
            server: env!("CARGO_PKG_VERSION").into(),
        },
        script: SCRIPT.into(),
    };
    let result = server::run(options, || {
        eprintln!("[niwaterm-server] listening on {}", socket.display());
    });
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("[niwaterm-server] {e}");
            ExitCode::FAILURE
        }
    }
}
