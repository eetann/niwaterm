import { describe, expect, test } from "bun:test";
import { createTimers } from "./timers";

function setup() {
  const calls: string[] = [];
  const timers = createTimers({
    setTimer: (id, ms) => calls.push(`set ${id} ${ms}`),
    clearTimer: (id) => calls.push(`clear ${id}`),
  });
  return { timers, calls };
}

describe("createTimers", () => {
  test("setTimeoutは1回だけ呼ぶ", () => {
    const { timers, calls } = setup();
    let n = 0;
    const id = timers.setTimeout(() => n++, 10);
    timers.fire(id);
    timers.fire(id);
    expect(n).toBe(1);
    expect(calls).toEqual([`set ${id} 10`]);
  });

  test("setIntervalは呼ぶたびに次を頼む", () => {
    const { timers, calls } = setup();
    let n = 0;
    const id = timers.setInterval(() => n++, 5);
    timers.fire(id);
    timers.fire(id);
    expect(n).toBe(2);
    expect(calls).toEqual([`set ${id} 5`, `set ${id} 5`, `set ${id} 5`]);
  });

  test("clearした後に届いても呼ばない", () => {
    const { timers, calls } = setup();
    let n = 0;
    const id = timers.setInterval(() => n++, 5);
    timers.clear(id);
    timers.clear(id);
    timers.clear(undefined);
    timers.fire(id);
    expect(n).toBe(0);
    expect(calls).toEqual([`set ${id} 5`, `clear ${id}`]);
  });

  test("負・数でない待ち時間は0にする", () => {
    const { timers, calls } = setup();
    timers.setTimeout(() => {}, -1);
    timers.setTimeout(() => {}, Number.NaN);
    timers.setTimeout(() => {});
    expect(calls).toEqual(["set 1 0", "set 2 0", "set 3 0"]);
  });
});
