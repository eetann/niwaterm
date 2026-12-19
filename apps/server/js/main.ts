// サーバーの内蔵QuickJSで最初に評価するスクリプト（build.rsがbunで1ファイルにまとめる）。
// グローバルの口を整え、Rust側が出来事を伝える`__niwaServer`を置く

import { watchUserConfig } from "../../../packages/core/user-config";
import { loadServerConfig } from "./config";
import { createRpc, type Handler } from "./rpc";
import { createTerminals } from "./terminals";
import { createTimers } from "./timers";

const timers = createTimers(__host);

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
});

const terminals = createTerminals(__host);

const options = JSON.parse(__host.options) as ServerOptions;
const configStatus = loadServerConfig(
  __host,
  { entry: options.config, packageEntry: options.packageEntry, log: __host.log },
  watchUserConfig,
);

const handlers: Record<string, Handler> = {
  ping: () => ({ pong: true }),
  ...terminals.handlers,
  "config.status": () => configStatus(),
};

const rpc = createRpc({
  handlers,
  send: (conn, message) => __host.send(conn, JSON.stringify(message)),
  log: (message) => __host.log("error", message),
});

globalThis.__niwaServer = {
  connected() {},
  message: rpc.message,
  disconnected() {},
  timer: timers.fire,
  terminal: terminals.event,
};
