// nsh版のアプリがCLIへ答えるハンドラー。ウィンドウは1つだけで、ブラウザ・ステータスバーなど
// まだ無い機能は「使えない」と答える。

import { createIpcHandler, type IpcHandler } from "../../../src/core/ipc-handler";
import type { WindowOps } from "../../../src/core/window-manager";
import type { WorkspaceManager } from "../../../src/core/workspace-manager";
import type { AppConfig } from "../config/app-config";

const UNAVAILABLE = { ok: false as const, error: "not available in this build yet" };

export interface AppIpcOptions {
  appVariant: string;
  pid: number;
  workspaceManager: WorkspaceManager;
  config: AppConfig;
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
    // プロジェクトローカル設定（.niwaterm/config.ts）のプリセットはまだ読まない
    getLayoutSource: () => ({
      global: config.resolved().layouts,
      resolveProjectRoot: async () => null,
      loadProjectLayouts: async () => ({}),
    }),
    increaseFontSize: () => config.increaseFontSize(),
    decreaseFontSize: () => config.decreaseFontSize(),
    resetFontSize: () => config.resetFontSize(),
    sendNotification: () => {},
    getKeybindings: () => config.resolved().keybindings,
    getConfigSummary: () => config.summary(),
    windowOps,
    setSidebarView: () => {},
    listHoverButtons: async () => [],
    revealHoverButton: () => {},
    statusBarOps: {
      refresh: () => UNAVAILABLE,
      toggle: () => UNAVAILABLE,
    },
  });
}
