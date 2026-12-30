import type { AnimatedValue } from "nsh";
import { expect, test } from "nsh/test";
import { createRecorder } from "../../../packages/core/testing-recorder";
import { createPanWatcher, watchPan } from "./pointer-drag";

/** 読むたびに`current`を返すだけの移動量 */
function fakePan() {
  let current = 0;
  const reads = createRecorder<number>();
  const value = {
    getValue: () => {
      reads.push(current);
      return Promise.resolve(current);
    },
  } as unknown as AnimatedValue;
  return {
    value,
    set(v: number) {
      current = v;
    },
    /** あと`count`回、読み終わるまで待つ。前の読み取りが済むまで次を読まないので、次が始まれば前は済んでいる */
    read: (count: number) => reads.waitFor(reads.items.length + count + 1),
  };
}

test("離すのを待たずに、移動量が変わるたびに知らせる（同じ値は1度だけ）", async () => {
  const pan = fakePan();
  const seen = createRecorder<number>();
  const stop = watchPan(pan.value, seen.push);
  await seen.waitFor(1);
  pan.set(10);
  await seen.waitFor(2);
  await pan.read(2);
  pan.set(25);
  await seen.waitFor(3);
  stop();
  expect(seen.items).toEqual([0, 10, 25]);
});

test("止めた後は知らせない", async () => {
  const pan = fakePan();
  const seen = createRecorder<number>();
  const stop = watchPan(pan.value, seen.push);
  await seen.waitFor(1);
  stop();
  pan.set(40);
  // 後から始めた同じ間隔の読み取りが何度か回る間、止めた方は知らせない
  const other = fakePan();
  const stopOther = watchPan(other.value, () => {});
  await other.read(3);
  stopOther();
  expect(seen.items).toEqual([0]);
});

test("始め直すと、前のドラッグの読み取りは止まる", async () => {
  const first = fakePan();
  const second = fakePan();
  const seen = createRecorder<string>();
  const watcher = createPanWatcher();
  watcher.start(first.value, (v) => seen.push(`first:${v}`));
  await seen.waitFor(1);
  watcher.start(second.value, (v) => seen.push(`second:${v}`));
  first.set(5);
  second.set(7);
  await second.read(3);
  watcher.stop();
  expect(seen.items).toEqual(["first:0", "second:7"]);
});
