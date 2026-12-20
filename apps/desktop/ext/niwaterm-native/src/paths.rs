//! 設定ディレクトリ・状態ディレクトリの解決。規則はサーバーと共有するniwaterm-protocolのpaths

pub use niwaterm_protocol::paths::{config_dir, state_dir, with_process_env};

/// ビルド時に決まったアプリ名（`niwaterm-wip`か`niwaterm-daily`）
pub const APP_VARIANT: &str = env!("NIWATERM_APP_VARIANT");
