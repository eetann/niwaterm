//! 設定ファイルのホットリロード用の変更検知。読み込んだファイルの更新時刻と大きさを見比べる。
//!
//! OSのファイル監視ではなく見比べにしているのは、監視する対象が「読み込んだファイル」そのものだから。
//! シンボリックリンク先の実体（dotfiles）、エディタのatomic save（別名で書いてrename）、
//! 設定ディレクトリの外から相対importしたファイルも、同じやり方で拾える。数十ファイルのstatなので軽い。

use std::{path::PathBuf, time::SystemTime};

/// ファイルごとの（更新時刻, 大きさ）。無いファイルはNone。前に取ったものと違えば、どれかが
/// 変わった・消えた・現れた
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Snapshot(Vec<Option<(SystemTime, u64)>>);

impl Snapshot {
    pub fn take(paths: &[PathBuf]) -> Self {
        Self(
            paths
                .iter()
                .map(|p| {
                    // metadataはシンボリックリンクをたどるため、リンク先の書き換えも拾う
                    let m = std::fs::metadata(p).ok()?;
                    Some((m.modified().ok()?, m.len()))
                })
                .collect(),
        )
    }
}
