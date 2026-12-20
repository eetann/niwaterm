// nsh版のアプリのGUIにしか無い機能（packages/core/gui-features.ts）。サーバーから回ってくる`gui.*`の呼び出しに答える

import type { NiwaNotifyOptions } from "@niwaterm/config";
import type { GuiFeatures } from "../../../packages/core/gui-features";
import { buildKeybindList } from "../../../packages/core/keybind-list";
import { revealedHover } from "../ui/hover-buttons";
import type { StatusBarOps } from "../../../packages/core/ipc-handler";
import type { AppConfig } from "../config/app-config";
import type { SidebarState } from "../ui/sidebar-state";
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
