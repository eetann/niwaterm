// CLI（niwa）への応答（packages/core/ipc-handler.ts）を、制御チャネルの`ipc.request`で受ける。
// リクエスト・応答の形はGUIのIPCサーバーが受けるHTTPと同じで、モデルへの操作はサーバーのモデルで、
// GUIにしか無い機能はattach中のGUIへ回して答える。

import type { ShellProfile } from "@niwaterm/config";
import { type GuiCall, remoteGuiFeatures } from "../../../packages/core/gui-features";
import {
  createIpcHandler,
  type IpcHandler,
  type IpcRequest,
  type IpcResponse,
} from "../../../packages/core/ipc-handler";
import type { LayoutSource } from "../../../packages/core/layout-presets";
import type { WindowOps } from "../../../packages/core/window-manager";
import type { WindowManager } from "./model";
import type { Handler } from "../../../packages/protocol/src/rpc";

export interface ServerIpcOptions {
  /** 応答元を名乗るアプリ名。CLIが狙ったインスタンスか確かめる */
  appVariant: string;
  pid: number;
  manager: WindowManager;
  gui: GuiCall;
  getShellProfiles(): ShellProfile[];
  getLayoutSource(): LayoutSource;
}

/** `ipc.request`の答え。本文がバイト列なら`bodyBase64`で返す */
export type IpcCallResult =
  | { status: number; headers: Record<string, string>; body: string }
  | { status: number; headers: Record<string, string>; bodyBase64: string };

function stringRecord(value: unknown, name: string): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${name} must be an object of strings`);
  }
  const entries = Object.entries(value);
  if (!entries.every(([, v]) => typeof v === "string")) {
    throw new Error(`${name} must be an object of strings`);
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

export function parseIpcRequest(params: unknown): IpcRequest {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw new Error("params must be an object");
  }
  const p = params as Record<string, unknown>;
  if (typeof p["method"] !== "string") throw new Error("method must be a string");
  if (typeof p["path"] !== "string") throw new Error("path must be a string");
  if (p["body"] !== undefined && typeof p["body"] !== "string") {
    throw new Error("body must be a string");
  }
  const headers = stringRecord(p["headers"], "headers");
  return {
    method: p["method"],
    path: p["path"],
    query: stringRecord(p["query"], "query"),
    // HTTPと同じく名前の大文字・小文字は区別しない（ipc-handlerは小文字で引く）
    headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
    body: p["body"] ?? "",
  };
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** サーバーのQuickJSには`btoa`が無いので自前で符号化する */
export function encodeBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += BASE64[(n >> 18) & 63];
    out += BASE64[(n >> 12) & 63];
    out += b === undefined ? "=" : BASE64[(n >> 6) & 63];
    out += c === undefined ? "=" : BASE64[n & 63];
  }
  return out;
}

export function toIpcCallResult(res: IpcResponse): IpcCallResult {
  if (typeof res.body === "string") {
    return { status: res.status, headers: res.headers, body: res.body };
  }
  return { status: res.status, headers: res.headers, bodyBase64: encodeBase64(res.body) };
}

export function createServerIpc(options: ServerIpcOptions): {
  handler: IpcHandler;
  handlers: Record<string, Handler>;
} {
  const { manager } = options;
  const windowOps: WindowOps = {
    newWindow: (cwd) => manager.newWindow(cwd),
    closeWindow: (windowId) => manager.closeWindow(windowId),
    listWindows: () => manager.listWindows(),
    windowIdOfTab: (tabId) => manager.windowIdOfTab(tabId),
    managerOf: (windowId) => manager.managerOf(windowId),
  };
  const handler = createIpcHandler({
    appVariant: options.appVariant,
    pid: options.pid,
    workspaceManager: manager,
    ...remoteGuiFeatures(options.gui),
    // WebViewのページを画像にする手段がサーバーに無いので、CLIが開き直して撮る
    captureScreenshot: null,
    getShellProfiles: options.getShellProfiles,
    getLayoutSource: options.getLayoutSource,
    windowOps,
  });
  return {
    handler,
    handlers: {
      "ipc.request": async (params) => toIpcCallResult(await handler(parseIpcRequest(params))),
    },
  };
}
