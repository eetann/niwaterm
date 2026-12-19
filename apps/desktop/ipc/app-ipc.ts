// nsh版のアプリのGUIにしか無い機能（packages/core/gui-features.ts）と、CLIへ答えるハンドラー。
// 単体で動くときはCLIへの応答に、サーバーのクライアントのときはサーバーから回ってくる`gui.*`への答えに使う。
// スクリーンショットなどまだ無い機能は「使えない」と答える。

import type { NiwaNotifyOptions } from "@niwaterm/config";
import type { GuiFeatures } from "../../../packages/core/gui-features";
import { createIpcHandler, type IpcHandler } from "../../../packages/core/ipc-handler";
import type { WindowOps } from "../../../packages/core/window-manager";
import type { WorkspaceManager } from "../../../packages/core/workspace-manager";
import { listHoverButtons } from "../../../packages/core/hover-buttons";
import { buildKeybindList } from "../../../packages/core/keybind-list";
import { revealedHover } from "../ui/hover-buttons";
import type { StatusBarOps } from "../../../packages/core/ipc-handler";
import type { AppConfig } from "../config/app-config";
import type { WindowManager } from "../layout/app-state";
import type { SidebarState } from "../ui/sidebar-state";
import { createLayoutSource } from "../config/project-config";
import { createNshBrowserBridge } from "../browser/browser-bridge";

export interface GuiFeaturesOptions {
  config: AppConfig;
  statusBarOps: StatusBarOps;
  sidebar: SidebarState;
  /** `niwa notify` */
  sendNotification: (options: NiwaNotifyOptions) => void;
  /** OSウィンドウを前面へ出す（`tab show`・ポップアップの昇格）。省略時はフォーカス中のウィンドウ */
  activateWindow: (windowId?: string | null) => void;
}

export function createGuiFeatures(options: GuiFeaturesOptions): GuiFeatures {
  const { config } = options;
  return {
    getCustomViews: () => config.resolved().customViews,
    activateWindow: (windowId) => options.activateWindow(windowId),
    browserBridge: createNshBrowserBridge(),
    increaseFontSize: () => config.increaseFontSize(),
    decreaseFontSize: () => config.decreaseFontSize(),
    resetFontSize: () => config.resetFontSize(),
    sendNotification: options.sendNotification,
    listKeybindings: () => buildKeybindList(config.resolved().keybindings),
    getConfigSummary: () => config.summary(),
    setSidebarView: (viewId) => options.sidebar.show(viewId),
    revealHoverButton: (tabId, position) =>
      revealedHover.set(position === null ? null : { tabId, position }),
    statusBarOps: options.statusBarOps,
  };
}

export interface AppIpcOptions {
  appVariant: string;
  pid: number;
  /** idで持ち主のウィンドウへ振り分けるWindowManager */
  windowManager: WindowManager;
  config: AppConfig;
  features: GuiFeatures;
}

export function createAppIpcHandler(options: AppIpcOptions): IpcHandler {
  const { windowManager, config } = options;
  const workspaceManager: WorkspaceManager = windowManager;
  const windowOps: WindowOps = {
    newWindow: (cwd) => windowManager.newWindow(cwd),
    closeWindow: (windowId) => windowManager.closeWindow(windowId),
    listWindows: () => windowManager.listWindows(),
    windowIdOfTab: (tabId) => windowManager.windowIdOfTab(tabId),
    managerOf: (windowId) => windowManager.managerOf(windowId),
  };
  return createIpcHandler({
    ...options.features,
    appVariant: options.appVariant,
    pid: options.pid,
    workspaceManager,
    // WebViewのページを画像にする手段がnshに無いので、CLIがBun.WebViewで開き直して撮る
    captureScreenshot: null,
    getShellProfiles: () => config.resolved().shellProfiles,
    getLayoutSource: () => createLayoutSource(config.resolved().layouts),
    listHoverButtons: (tabId) => listHoverButtons(config.resolved(), workspaceManager, tabId),
    windowOps,
  });
}
