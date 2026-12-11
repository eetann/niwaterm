import { describe, expect, test } from "./testing";
import { createNotificationClickPoller } from "./notification-click-poller";

/** 時刻とタイマーを手で進めるための偽物 */
function createFakeClock() {
  let time = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void; ms: number }>();
  return {
    now: () => time,
    setTimer(fn: () => void, ms: number) {
      const id = nextId++;
      timers.set(id, { at: time + ms, fn, ms });
      return id;
    },
    clearTimer(handle: unknown) {
      timers.delete(handle as number);
    },
    /** 予約中のタイマーの間隔の一覧 */
    pendingDelays: () => [...timers.values()].map((t) => t.ms),
    advance(ms: number) {
      const until = time + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= until)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        time = due[1].at;
        due[1].fn();
      }
      time = until;
    },
  };
}

function setup(queue: string[] = []) {
  const clock = createFakeClock();
  const clicked: string[] = [];
  const poller = createNotificationClickPoller({
    poll: () => queue.shift() ?? null,
    onClick: (tabId) => clicked.push(tabId),
    fastIntervalMs: 300,
    slowIntervalMs: 2000,
    fastWindowMs: 60_000,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  return { clock, clicked, poller, queue };
}

describe("createNotificationClickPoller", () => {
  test("通知を出すまではタイマーを予約しない", () => {
    const { clock } = setup();
    expect(clock.pendingDelays()).toEqual([]);
  });

  test("通知直後は短い間隔で回り、キューに溜まったクリックを全部取り出す", () => {
    const { clock, clicked, poller, queue } = setup();
    poller.notifySent();
    expect(clock.pendingDelays()).toEqual([300]);

    queue.push("a", "b");
    clock.advance(300);
    expect(clicked).toEqual(["a", "b"]);
    expect(clock.pendingDelays()).toEqual([300]);
  });

  test("通知から時間が経つと長い間隔へ落ちる", () => {
    const { clock, poller } = setup();
    poller.notifySent();
    clock.advance(60_000);
    expect(clock.pendingDelays()).toEqual([2000]);
  });

  test("長い間隔で待っている間に通知を出すと、短い間隔で予約し直す", () => {
    const { clock, poller } = setup();
    poller.notifySent();
    clock.advance(61_000);
    expect(clock.pendingDelays()).toEqual([2000]);

    poller.notifySent();
    expect(clock.pendingDelays()).toEqual([300]);
  });

  test("短い間隔で回っている最中の通知ではタイマーを重複して予約しない", () => {
    const { clock, poller } = setup();
    poller.notifySent();
    poller.notifySent();
    expect(clock.pendingDelays()).toEqual([300]);
  });

  test("disposeすると以後は予約しない", () => {
    const { clock, poller } = setup();
    poller.notifySent();
    poller.dispose();
    expect(clock.pendingDelays()).toEqual([]);
    poller.notifySent();
    expect(clock.pendingDelays()).toEqual([]);
  });
});
