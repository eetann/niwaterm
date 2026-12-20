// サーバーのQuickJSに無いグローバル（console・タイマー・TextDecoder）を置く。ほかのモジュールが読み込まれた時点で
// 使えるよう、main.tsが最初にimportする

import { ServerTextDecoder } from "./text-decoder";
import { createTimers } from "./timers";

export const timers = createTimers(__host);

function format(args: unknown[]): string {
  return args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
}

Object.assign(globalThis, {
  console: {
    log: (...args: unknown[]) => __host.log("log", format(args)),
    error: (...args: unknown[]) => __host.log("error", format(args)),
  },
  setTimeout: timers.setTimeout,
  setInterval: timers.setInterval,
  clearTimeout: timers.clear,
  clearInterval: timers.clear,
  TextDecoder: ServerTextDecoder,
});
