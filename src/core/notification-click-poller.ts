// クリックされた通知をネイティブ側のキューから取り出すポーリングの間隔を決める。
// 常に短い間隔で回すとアイドル中もプロセスが毎秒何度も起き、macOSにバッテリー消費が大きいアプリと
// 判定される。通知を一度も出していない間は回さず、クリックされやすい通知直後だけ間隔を詰める。

export interface NotificationClickPollerOptions {
  /** クリックされた通知のtabIdを古い順に1件取り出す。無ければnull */
  poll(): string | null;
  onClick(tabId: string): void;
  /** 通知を出した直後の間隔。バナーをすぐ押したときに遷移が遅れて見えない程度にする */
  fastIntervalMs?: number;
  /** それ以外の間隔。通知センターから後で押された通知を拾うためだけに回す */
  slowIntervalMs?: number;
  /** 通知を出してからfastIntervalMsで回し続ける時間 */
  fastWindowMs?: number;
  now?(): number;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
}

export interface NotificationClickPoller {
  /** クリックで遷移できる通知（tabId付き）を出したときに呼ぶ */
  notifySent(): void;
  dispose(): void;
}

const DEFAULT_FAST_INTERVAL_MS = 300;
const DEFAULT_SLOW_INTERVAL_MS = 2000;
const DEFAULT_FAST_WINDOW_MS = 60_000;

export function createNotificationClickPoller(
  opts: NotificationClickPollerOptions,
): NotificationClickPoller {
  const fastIntervalMs = opts.fastIntervalMs ?? DEFAULT_FAST_INTERVAL_MS;
  const slowIntervalMs = opts.slowIntervalMs ?? DEFAULT_SLOW_INTERVAL_MS;
  const fastWindowMs = opts.fastWindowMs ?? DEFAULT_FAST_WINDOW_MS;
  const now = opts.now ?? Date.now;
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer =
    opts.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  let timer: unknown = null;
  let scheduledDelay = 0;
  let fastUntil = 0;
  let disposed = false;

  function nextDelay(): number {
    return now() < fastUntil ? fastIntervalMs : slowIntervalMs;
  }

  function schedule(): void {
    scheduledDelay = nextDelay();
    timer = setTimer(tick, scheduledDelay);
  }

  function tick(): void {
    timer = null;
    if (disposed) return;
    for (let tabId = opts.poll(); tabId; tabId = opts.poll()) {
      opts.onClick(tabId);
    }
    schedule();
  }

  return {
    notifySent() {
      if (disposed) return;
      fastUntil = now() + fastWindowMs;
      if (timer !== null) {
        if (scheduledDelay <= fastIntervalMs) return;
        clearTimer(timer);
      }
      schedule();
    },
    dispose() {
      disposed = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
  };
}
