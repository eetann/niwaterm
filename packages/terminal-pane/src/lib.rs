//! ターミナル1枚を描くnshの部品。描画・IME・キーとマウスの入力・選択・スクロールを受け持つ。
//! niwatermのサーバーやタブには依存しないので、ほかのnshアプリのRust拡張からも使える。
//!
//! 使う側は[`term::Session`]を作って[`PaneSession`]に包み、[`register`]した番号を
//! [`TerminalPane`]へ渡す

mod font;
mod ime_window;
mod keys;
mod mouse;
mod paint;
mod pane;
mod scrollbar;
mod selection;
mod state;

pub use niwaterm_term as term;
use niwaterm_term::vt;

pub use pane::*;
pub use state::{Highlight, PaneSession, Shared, get, register, unregister};
