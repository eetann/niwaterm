// CLI（niwa）への応答（packages/core/ipc-handler.ts）を、制御チャネルの`ipc.request`で受ける。
// リクエスト・応答の形はGUIのIPCサーバーが受けるHTTPと同じで、モデルへの操作はサーバーのモデルで、
// GUIにしか無い機能はattach中のGUIへ回して答える。

import type { ShellProfile } from "@niwaterm/config";
import { type GuiCall, remoteGuiFeatures } from "../../../packages/core/gui-features";
import {
  createIpcHandler,
  type HoverButtonListEntry,
  type IpcHandler,
  type IpcRequest,
  type IpcResponse,
} from "../../../packages/core/ipc-handler";
import type { TabId } from "../../../packages/core/tile-layout";
import type { LayoutSource } from "../../../packages/core/layout-presets";
import type { WindowOps } from "../../../packages/core/window-manager";
import type { WindowManager } from "./model";
import { encodeBase64, IPC_REQUEST, type IpcCallResult } from "../../../packages/protocol/src/ipc";
import type { Handler } from "../../../packages/protocol/src/rpc";

export interface ServerIpcOptions {
  /** 応答元を名乗るアプリ名。CLIが狙ったインスタンスか確かめる */
  appVariant: string;
  pid: number;
  manager: WindowManager;
  gui: GuiCall;
  getShellProfiles(): ShellProfile[];
  getLayoutSource(): LayoutSource;
  /** `niwa tab hover list`。ホバーボタンの関数はサーバーの設定VMで動く */
  listHoverButtons(tabId: TabId): Promise<HoverButtonListEntry[]>;
}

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
    listHoverButtons: options.listHoverButtons,
    windowOps,
  });
  return {
    handler,
    handlers: {
      [IPC_REQUEST]: async (params) => toIpcCallResult(await handler(parseIpcRequest(params))),
    },
  };
}
