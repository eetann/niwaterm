//! 設定ファイルのホットリロード用の変更検知。読み込んだファイルの更新時刻と大きさ（[`Snapshot`]）を
//! 定期的に見比べ、変わったらアプリのJSへ知らせる。

use std::{
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use niwaterm_config_vm::Snapshot;
use nsh_core::prelude::*;
use tokio::sync::mpsc::UnboundedReceiver;

/// 見比べる間隔
const INTERVAL: Duration = Duration::from_millis(300);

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
