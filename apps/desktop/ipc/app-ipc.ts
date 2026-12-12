// nsh版のアプリがCLIへ答えるハンドラー。ウィンドウは1つだけで、ブラウザなど
// まだ無い機能は「使えない」と答える。

import { createIpcHandler, type IpcHandler } from "../../../src/core/ipc-handler";
import type { WindowOps } from "../../../src/core/window-manager";
import type { WorkspaceManager } from "../../../src/core/workspace-manager";
import { hoverButtonContextOf } from "../../../src/core/tab-context";
import type { StatusBarOps } from "../../../src/core/ipc-handler";
import type { AppConfig } from "../config/app-config";
import { createLayoutSource } from "../config/project-config";

const UNAVAILABLE = { ok: false as const, error: "not available in this build yet" };

export interface AppIpcOptions {
  appVariant: string;
  pid: number;
  workspaceManager: WorkspaceManager;
  config: AppConfig;
  statusBarOps: StatusBarOps;
}

export function createAppIpcHandler(options: AppIpcOptions): IpcHandler {
  const { workspaceManager, config } = options;
  const windowOps: WindowOps = {
    newWindow: () => null,
    closeWindow: () => false,
    listWindows: () => [],
    windowIdOfTab: () => null,
    managerOf: () => workspaceManager,
  };
  return createIpcHandler({
    appVariant: options.appVariant,
    pid: options.pid,
    workspaceManager,
    getCustomViews: () => [],
    activateWindow: () => {},
    browserBridge: {
      navigate: async () => UNAVAILABLE,
      getText: async () => UNAVAILABLE,
      getHtml: async () => UNAVAILABLE,
      getUrl: async () => UNAVAILABLE,
    },
    captureScreenshot: async () => UNAVAILABLE,
    getShellProfiles: () => config.resolved().shellProfiles,
    getLayoutSource: () => createLayoutSource(config.resolved().layouts),
    increaseFontSize: () => config.increaseFontSize(),
    decreaseFontSize: () => config.decreaseFontSize(),
    resetFontSize: () => config.resetFontSize(),
    sendNotification: () => {},
    getKeybindings: () => config.resolved().keybindings,
    getConfigSummary: () => config.summary(),
    windowOps,
    setSidebarView: () => {},
    listHoverButtons: async (tabId) => {
      const { hoverButtons, hoverButtonsHandle } = config.resolved();
      const ctx = hoverButtonContextOf(workspaceManager, tabId);
      const activeIds = new Set(hoverButtonsHandle.activeIdsByTab([ctx])[tabId] ?? []);
      const entries = [];
      for (const button of hoverButtons) {
        if (!activeIds.has(button.id)) continue;
        entries.push({
          id: button.id,
          position: button.position,
          items: await hoverButtonsHandle.build(ctx, button.id),
        });
      }
      return entries;
    },
    // ホバーボタンはまだ画面に出さないので、出す・しまうは受け付けるだけ
    revealHoverButton: () => {},
    statusBarOps: options.statusBarOps,
  });
}
