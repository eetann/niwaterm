// QuickJSには無いsetTimeout系を、Rust側のタイマー（__host.setTimer）の上に作る。
// packages/core/はsetTimeout・setInterval・queueMicrotaskを使う（tsconfig.core.d.ts）

export interface TimerHost {
  setTimer(id: number, ms: number): void;
  clearTimer(id: number): void;
}

interface Entry {
  fn: () => void;
  /** setIntervalなら間隔、setTimeoutならnull */
  interval: number | null;
}

export interface Timers {
  setTimeout(fn: () => void, ms?: number): number;
  setInterval(fn: () => void, ms?: number): number;
  clear(id: number | undefined): void;
  /** Rust側から期限が来たタイマーの番号を受ける */
  fire(id: number): void;
}

function delay(ms: number | undefined): number {
  return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms : 0;
}

export function createTimers(host: TimerHost): Timers {
  const entries = new Map<number, Entry>();
  let next = 0;

  function add(fn: () => void, ms: number | undefined, repeat: boolean): number {
    next += 1;
    const wait = delay(ms);
    entries.set(next, { fn, interval: repeat ? wait : null });
    host.setTimer(next, wait);
    return next;
  }

  return {
    setTimeout: (fn, ms) => add(fn, ms, false),
    setInterval: (fn, ms) => add(fn, ms, true),
    clear(id) {
      if (id === undefined || !entries.delete(id)) return;
      host.clearTimer(id);
    },
    fire(id) {
      const entry = entries.get(id);
      if (!entry) return;
      if (entry.interval === null) entries.delete(id);
      else host.setTimer(id, entry.interval);
      entry.fn();
    },
  };
}
