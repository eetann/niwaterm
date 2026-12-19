//! 接続への書き込み。書き込みは接続ごとの専用スレッドで行い、メインループと端末のスレッドは
//! [`ConnWriter`]でフレームを積むだけにする。遅いクライアントに、ほかの接続や端末を止めさせないため。
//!
//! 積んだまままだ書けていないバイト数を数えておき、端末のスレッドはこれで「遅れすぎた」クライアントを
//! 見分ける（溜まったバイト列を送り続けず、捌けてからスナップショットで合わせ直す。ADR 0012）

use std::{
    io::Write,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc::{self, Sender},
    },
    thread,
};

use crate::{frame, socket::Stream};

/// 書き込み待ちがこれ以下まで減ったら「捌けた」とみなす
pub const DRAIN_LOW: usize = 256 * 1024;

enum Outgoing {
    Bytes(Vec<u8>),
    /// ここまでを書いたら切る
    Close,
}

#[derive(Default)]
struct State {
    /// 積んだがまだ書けていないバイト数
    queued: AtomicUsize,
    /// 捌けたら知らせてほしい
    want_drain: AtomicBool,
}

/// 1つの接続への書き込み口。複製して複数のスレッドから使える
#[derive(Clone)]
pub struct ConnWriter {
    pub conn: u64,
    tx: Sender<Outgoing>,
    state: Arc<State>,
}

impl ConnWriter {
    /// 書き込みのスレッドを立てる。`on_drain`は[`ConnWriter::want_drain`]の後で書き込み待ちが
    /// [`DRAIN_LOW`]まで減ったときに、書き込みのスレッドから呼ばれる
    pub fn spawn(
        conn: u64,
        mut stream: Stream,
        on_drain: impl Fn() + Send + 'static,
    ) -> std::io::Result<Self> {
        let (tx, rx) = mpsc::channel::<Outgoing>();
        let state = Arc::new(State::default());
        let shared = state.clone();
        thread::Builder::new()
            .name(format!("conn-{conn}-write"))
            .spawn(move || {
                for out in rx {
                    match out {
                        Outgoing::Bytes(bytes) => {
                            if stream.write_all(&bytes).is_err() {
                                break;
                            }
                            let left = shared.queued.fetch_sub(bytes.len(), Ordering::AcqRel)
                                - bytes.len();
                            if left <= DRAIN_LOW && shared.want_drain.swap(false, Ordering::AcqRel)
                            {
                                on_drain();
                            }
                        }
                        Outgoing::Close => break,
                    }
                }
                // 読み取りのスレッドも終わらせ、切れたことをメインループへ届けさせる
                stream.shutdown();
            })?;
        Ok(Self { conn, tx, state })
    }

    /// フレームを1つ積む。上限を超えるペイロードは捨てて`false`を返す
    pub fn send(&self, channel: u32, payload: &[u8]) -> bool {
        if payload.len() > frame::MAX_PAYLOAD {
            eprintln!(
                "[niwaterm-server] connection {}: dropped a frame of {} bytes on channel {channel}",
                self.conn,
                payload.len()
            );
            return false;
        }
        let bytes = frame::encode(channel, payload);
        let len = bytes.len();
        self.state.queued.fetch_add(len, Ordering::AcqRel);
        if self.tx.send(Outgoing::Bytes(bytes)).is_err() {
            self.state.queued.fetch_sub(len, Ordering::AcqRel);
            return false;
        }
        true
    }

    /// それまでに積んだものを書いてから切る
    pub fn close(&self) {
        let _ = self.tx.send(Outgoing::Close);
    }

    /// 積んだがまだ書けていないバイト数
    pub fn queued(&self) -> usize {
        self.state.queued.load(Ordering::Acquire)
    }

    /// 捌けたら`on_drain`で知らせてもらう。頼んだ時点で既に捌けていれば、知らせは来ずに`true`を返す
    /// （呼び出し側がその場で済ませる）
    pub fn want_drain(&self) -> bool {
        self.state.want_drain.store(true, Ordering::Release);
        self.queued() <= DRAIN_LOW && self.state.want_drain.swap(false, Ordering::AcqRel)
    }
}
