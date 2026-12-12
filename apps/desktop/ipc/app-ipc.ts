// nsh版のアプリがCLIへ答えるハンドラー。ウィンドウは1つだけで、ブラウザ・ステータスバーなど
// まだ無い機能は「使えない」と答える。

import { createIpcHandler, type IpcHandler } from "../../../src/core/ipc-handler";
import type { WindowOps } from "../../../src/core/window-manager";
import type { WorkspaceManager } from "../../../src/core/workspace-manager";

const UNAVAILABLE = { ok: false as const, error: "not available in this build yet" };

export interface AppIpcOptions {
  appVariant: string;
  pid: number;
  workspaceManager: WorkspaceManager;
}

export function createAppIpcHandler(options: AppIpcOptions): IpcHandler {
  const { workspaceManager } = options;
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
    getShellProfiles: () => [],
    getLayoutSource: () => ({
      global: {},
      resolveProjectRoot: async () => null,
      loadProjectLayouts: async () => ({}),
    }),
    increaseFontSize: () => 0,
    decreaseFontSize: () => 0,
    resetFontSize: () => 0,
    sendNotification: () => {},
    getKeybindings: () => ({}),
    getConfigSummary: () => ({
      configFile: "",
      configFileLoaded: false,
      loadError: null,
      diagnostics: [],
      sections: [],
    }),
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
