use std::{path::PathBuf, process::ExitCode};

use niwaterm_server::{
    SCRIPT,
    handshake::ServerInfo,
    server::{self, Options},
};

const USAGE: &str = "usage: niwaterm-server [--app-variant <name>] [--socket <path>] [--state-dir <dir>] [--config <niwaterm.config.ts>] [--bridge]

--socketを省くと、アプリ名（--app-variant）の状態ディレクトリのserver.sockで待ち受け、
--state-dir・--configも省いたものはGUIと同じ既定の置き場所を使う";

/// `--app-variant`を渡されなかったときに名乗るアプリ名
const DEFAULT_APP_VARIANT: &str = "niwaterm";

struct Args {
    socket: PathBuf,
    config: Option<PathBuf>,
    state_dir: Option<PathBuf>,
    app_variant: String,
    bridge: bool,
}

fn parse_args() -> Result<Args, String> {
    let mut args = std::env::args().skip(1);
    let mut socket = None;
    let mut config = None;
    let mut state_dir = None;
    let mut app_variant = None;
    let mut bridge = false;
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--socket" => socket = args.next().map(PathBuf::from),
            "--config" => config = args.next().map(PathBuf::from),
            "--state-dir" => state_dir = args.next().map(PathBuf::from),
            "--app-variant" => app_variant = args.next(),
            "--bridge" => bridge = true,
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
    let app_variant = app_variant.unwrap_or_else(|| DEFAULT_APP_VARIANT.into());
    let (socket, state_dir, config) = match socket {
        // テストのように待ち受け先だけを渡されたら、渡されなかった状態・設定は使わない
        Some(socket) => (socket, state_dir, config),
        None => niwaterm_protocol::paths::with_process_env(|env| {
            let state_dir =
                state_dir.unwrap_or_else(|| niwaterm_protocol::paths::state_dir(env, &app_variant));
            let config = config.unwrap_or_else(|| {
                niwaterm_protocol::paths::config_dir(env).join("niwaterm.config.ts")
            });
            (
                niwaterm_protocol::paths::socket_path(&state_dir),
                Some(state_dir),
                Some(config),
            )
        }),
    };
    Ok(Args {
        socket,
        config,
        state_dir,
        app_variant,
        bridge,
    })
}
fn main() -> ExitCode {
    let args = match parse_args() {
        Ok(a) => a,
        Err(e) => {
            eprintln!("{e}");
            return ExitCode::from(2);
        }
    };
    let vt = match niwaterm_term::vt::build_info() {
        Ok(info) => info.id,
        Err(e) => {
            eprintln!("[niwaterm-server] cannot load libghostty-vt: {e}");
            return ExitCode::FAILURE;
        }
    };
    let socket = args.socket.clone();
    let options = Options {
        socket: args.socket,
        config: args.config,
        state_dir: args.state_dir,
        app_variant: args.app_variant,
        bridge: args.bridge,
        info: ServerInfo {
            vt,
            server: niwaterm_protocol::server_build(
                env!("CARGO_PKG_VERSION"),
                std::env::current_exe().ok().as_deref(),
            ),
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
