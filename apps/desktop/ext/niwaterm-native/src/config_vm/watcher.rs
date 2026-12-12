//! 設定ファイルのホットリロード用の変更検知。読み込んだファイルの更新時刻と大きさを定期的に見比べる。
//!
//! OSのファイル監視ではなく見比べにしているのは、監視する対象が「読み込んだファイル」そのものだから。
//! シンボリックリンク先の実体（dotfiles）、エディタのatomic save（別名で書いてrename）、
//! 設定ディレクトリの外から相対importしたファイルも、同じやり方で拾える。数十ファイルのstatなので軽い。

use std::{
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, SystemTime},
};

use nsh_core::prelude::*;
use tokio::sync::mpsc::UnboundedReceiver;

/// 見比べる間隔
const INTERVAL: Duration = Duration::from_millis(300);

/// ファイルごとの（更新時刻, 大きさ）。無いファイルはNone
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Snapshot(Vec<Option<(SystemTime, u64)>>);

impl Snapshot {
    pub(super) fn take(paths: &[PathBuf]) -> Self {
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

/// 設定ファイルの変更を知らせる。捨てると見張りをやめる。
#[class]
pub struct ConfigWatcher {
    stop: Arc<AtomicBool>,
    /// 待っている`changed`が持ち出している間はNone
    changes: Option<UnboundedReceiver<()>>,
}

impl Drop for ConfigWatcher {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

#[class]
impl ConfigWatcher {
    /// `paths`（`ConfigVm.load`の`files`）のどれかが変わる・消える・現れるのを見張る。
    pub fn new(paths: Vec<String>) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<()>();
        let flag = stop.clone();
        std::thread::spawn(move || {
            let mut last = Snapshot::take(&paths);
            while !flag.load(Ordering::Relaxed) {
                std::thread::sleep(INTERVAL);
                let now = Snapshot::take(&paths);
                if now != last {
                    last = now;
                    if tx.send(()).is_err() {
                        break;
                    }
                }
            }
        });
        Self {
            stop,
            changes: Some(rx),
        }
    }

    /// 次に変わるまで待つ。見張りをやめた（`close`した）らfalse。
    pub async fn changed(this: Instance<Self>) -> bool {
        let Some(mut rx) = this.with_mut(|w| w.changes.take()) else {
            return false;
        };
        let changed = rx.recv().await.is_some();
        // 立て続けの書き込み（複数ファイルの保存）は1回の読み直しにまとめる
        while rx.try_recv().is_ok() {}
        if !this.is_disposed() {
            this.with_mut(|w| w.changes = Some(rx));
        }
        changed
    }

    /// 見張りをやめる。
    pub fn close(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}
