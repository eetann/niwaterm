// ドラッグの途中を、離すのを待たずに反映するための読み取り（サイドバーの並び替えの線・幅、タイルの分割）。
// nshのpanは移動の途中をJSへ知らせないので、panが動かしているAnimatedValueをフレームごとに読む。

import type { AnimatedValue } from "nsh";

/** 読みに行く間隔(ms)。表示の1フレームほど */
const POLL_MS = 16;

/**
 * `value`（panで動かしている移動量）が変わるたびに`onValue`を呼ぶ。返り値で止める。
 * 前の読み取りが返る前には次を読まない
 */
export function watchPan(value: AnimatedValue, onValue: (value: number) => void): () => void {
  let stopped = false;
  let reading = false;
  let last: number | null = null;
  let failed = false;
  const timer = setInterval(() => {
    if (reading) return;
    reading = true;
    value
      .getValue()
      .then((v) => {
        if (stopped || v === last) return;
        last = v;
        onValue(v);
      })
      .catch((err: unknown) => {
        // フレームごとに読むので、続けて失敗しても1度だけ残す
        if (stopped || failed) return;
        failed = true;
        console.error(`[drag] 移動量を読めませんでした: ${String(err)}`);
      })
      .finally(() => {
        reading = false;
      });
  }, POLL_MS);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

/** ドラッグ1つ分の読み取り。始め直すと前の読み取りは止まる */
export interface PanWatcher {
  start(value: AnimatedValue, onValue: (value: number) => void): void;
  stop(): void;
}

export function createPanWatcher(): PanWatcher {
  let stop: (() => void) | null = null;
  return {
    start(value, onValue) {
      stop?.();
      stop = watchPan(value, onValue);
    },
    stop() {
      stop?.();
      stop = null;
    },
  };
}
