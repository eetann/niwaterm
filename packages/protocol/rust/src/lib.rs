//! サーバーとクライアントの間のプロトコルのうち、Rustで読み書きする部分（フレーム・端末のストリーム・
//! unix domain socket）。形の正本はpackages/protocol/src/のTypeScriptで、両方のテストが
//! packages/protocol/test-vectors.jsonを読む。サーバー（apps/server）とGUIのRust拡張が使う

pub mod frame;
pub mod socket;
pub mod stream;

/// packages/protocol/src/control.tsの`PROTOCOL_VERSION`と揃える
pub const PROTOCOL_VERSION: u64 = 2;
