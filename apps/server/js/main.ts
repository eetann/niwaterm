// サーバーの内蔵QuickJSで最初に評価するスクリプト（build.rsがbunで1ファイルにまとめる）。
// モデル・端末・設定を組み立て、Rust側が出来事を伝える`__niwaServer`を置く

import { timers } from "./globals";

import type { NiwatermConfig } from "@niwaterm/config";
import { watchUserConfig } from "../../../packages/core/user-config";
import type { Notify } from "../../../packages/protocol/src/control";
import { loadServerConfig } from "./config";
import { createServerModel } from "./model";
import { createRpc, type Handler } from "./rpc";
import { createServerSessions } from "./session";
import { createTerminals } from "./terminals";

const options = JSON.parse(__host.options) as ServerOptions;
const terminals = createTerminals(__host);

/** モデルの変化を知らせる接続（`model.subscribe`した接続） */
const subscribers = new Set<number>();

const model = createServerModel({
  createSession: createServerSessions(__host, terminals, options.platform),
  platform: options.platform,
  stateFiles:
    options.stateDir === null
      ? null
      : {
          read: (name) => __host.readStateFile(name) ?? null,
          write: (name, text) => __host.writeStateFile(name, text),
        },
  dirExists: (path) => __host.dirExists(path),
  log: __host.log,
  onChanged() {
    if (subscribers.size === 0) return;
    const message: Notify = { type: "notify", method: "model.changed", params: model.snapshot() };
    const text = JSON.stringify(message);
    for (const conn of subscribers) __host.send(conn, text);
  },
  // GUIだけのときと同じく、最後のタブを閉じたら終わる（常駐の仕方はサーバーの起動・停止の作りで決める）
  onAllClosed: () => __host.exit(),
});

const configStatus = loadServerConfig(
  __host,
  {
    entry: options.config,
    packageEntry: options.packageEntry,
    log: __host.log,
    onLoad: (config) => model.setConfig(config as NiwatermConfig | null),
  },
  watchUserConfig,
);

const handlers: Record<string, Handler> = {
  ping: () => ({ pong: true }),
  ...terminals.handlers,
  "config.status": () => configStatus(),
  "model.snapshot": () => model.snapshot(),
  "model.call": (params) => model.call(params),
  // 以降の変化を`model.changed`で受け取る。今の状態を返す
  "model.subscribe": (_params, { conn }) => {
    subscribers.add(conn);
    return model.snapshot();
  },
  "model.unsubscribe": (_params, { conn }) => {
    subscribers.delete(conn);
    return null;
  },
};

const rpc = createRpc({
  handlers,
  send: (conn, message) => __host.send(conn, JSON.stringify(message)),
  log: (message) => __host.log("error", message),
});

globalThis.__niwaServer = {
  connected() {},
  message: rpc.message,
  disconnected(conn) {
    subscribers.delete(conn);
  },
  timer: timers.fire,
  terminal: terminals.event,
};
