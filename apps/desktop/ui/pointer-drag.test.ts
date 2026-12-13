import type { AnimatedValue } from "nsh";
import { expect, test } from "nsh/test";
import { createPanWatcher, watchPan } from "./pointer-drag";

/** 読むたびに`current`を返すだけの移動量 */
function fakePan(): { value: AnimatedValue; set(v: number): void } {
  let current = 0;
  const value = { getValue: () => Promise.resolve(current) } as unknown as AnimatedValue;
  return {
    value,
    set(v) {
      current = v;
    },
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 60));

test("離すのを待たずに、移動量が変わるたびに知らせる（同じ値は1度だけ）", async () => {
  const pan = fakePan();
  const seen: number[] = [];
  const stop = watchPan(pan.value, (v) => seen.push(v));
  await tick();
  pan.set(10);
  await tick();
  await tick();
  pan.set(25);
  await tick();
  stop();
  expect(seen).toEqual([0, 10, 25]);
});

test("止めた後は知らせない", async () => {
  const pan = fakePan();
  const seen: number[] = [];
  const stop = watchPan(pan.value, (v) => seen.push(v));
  await tick();
  stop();
  pan.set(40);
  await tick();
  expect(seen).toEqual([0]);
});

test("始め直すと、前のドラッグの読み取りは止まる", async () => {
  const first = fakePan();
  const second = fakePan();
  const seen: string[] = [];
  const watcher = createPanWatcher();
  watcher.start(first.value, (v) => seen.push(`first:${v}`));
  await tick();
  watcher.start(second.value, (v) => seen.push(`second:${v}`));
  first.set(5);
  second.set(7);
  await tick();
  watcher.stop();
  expect(seen).toEqual(["first:0", "second:7"]);
});
