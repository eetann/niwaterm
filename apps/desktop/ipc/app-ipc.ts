// nsh版のアプリがCLIへ答えるハンドラー。レイアウト（Workspace・Board・Tile・Tab）をまだ
// 持たないため、タブを扱う問い合わせには空のワークスペースとして答え、ブラウザ・ステータスバーなど
// 無い機能は「使えない」と答える。

import { createIpcHandler, type IpcHandler } from "../../../src/core/ipc-handler";
import type { WindowOps } from "../../../src/core/window-manager";
import { createWorkspaceManager } from "../../../src/core/workspace-manager";

const UNAVAILABLE = { ok: false as const, error: "not available in this build yet" };

export interface AppIpcOptions {
  appVariant: string;
  pid: number;
}

export function createAppIpcHandler(options: AppIpcOptions): IpcHandler {
  const workspaceManager = createWorkspaceManager({
    initialCols: 80,
    initialRows: 24,
    onDirty: () => {},
    onAllWorkspacesClosed: () => {},
    createSession: () => {
      throw new Error("terminal tabs are not available in this build yet");
    },
  });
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
