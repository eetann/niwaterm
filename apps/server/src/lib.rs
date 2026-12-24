//! niwatermのヘッドレスのサーバー（ADR 0011）。PTY・端末の正本・ワークスペースのモデルを持ち、
//! GUI・CLI・スマホはunix socketで繋ぐクライアントになる。
//!
//! 1本の接続にフレーム（[`frame`]）で制御と端末のストリームを多重化し、制御の呼び出しは
//! 内蔵QuickJS（[`js`]）で動くJS（js/main.ts）が答える。

pub mod autostart;
pub mod bridge;
pub mod config;
pub mod conn;
pub mod guest_config;
pub mod handshake;
pub mod js;
pub mod process;
pub mod process_record;
pub mod remote;
pub mod server;
pub mod state_file;
pub mod tailscale;
pub mod terminal;
pub mod tunnel;

pub use niwaterm_protocol::{frame, socket, stream};

/// build.rsがbunでまとめたサーバーのJS
pub const SCRIPT: &str = include_str!(concat!(env!("OUT_DIR"), "/server.js"));
