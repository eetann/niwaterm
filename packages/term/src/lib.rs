//! niwatermの端末の芯。PTY（`pty`）・libghostty-vtのエミュレータ（`vt`）と、その2つを
//! つないだ端末セッション（[`Session`]）を持つ。
//!
//! GUI（nsh）にもサーバーにも依存しない。描画・選択・コピーモードのような画面側の状態は
//! 使う側が持つ（ADR 0012）

pub mod pty;
mod session;
pub mod vt;

pub use session::{Session, SpawnOptions};
