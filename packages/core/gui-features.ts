// CLIへの応答（ipc-handler.ts）が使う、GUIにしか無い機能（フォント・通知・サイドバー・ホバーボタン・
// ステータスバー・ブラウザタブ・ウィンドウの前面化など）。サーバーはこれらを持たないので、attach中のGUIへ
// 制御チャネルの呼び出しで回す。呼ぶ側（サーバー）と答える側（GUI）の名前と形をここで揃える。

import type { HoverButtonPosition, NiwaNotifyOptions } from "@niwaterm/config";
import type { BrowserBridge } from "./browser-bridge";
import { GuiUnavailableError, type IpcHandlerDeps } from "./ipc-handler";
import type { TabId } from "./tile-layout";
import type { WindowId } from "./window-manager";

export type GuiFeatures = Pick<
  IpcHandlerDeps,
  | "getCustomViews"
  | "activateWindow"
  | "browserBridge"
  | "increaseFontSize"
  | "decreaseFontSize"
  | "resetFontSize"
  | "sendNotification"
  | "listKeybindings"
  | "getConfigSummary"
  | "setSidebarView"
  | "revealHoverButton"
  | "statusBarOps"
>;

/** GUIの`method`を呼ぶ。GUIが居なければ`GuiUnavailableError`で失敗する */
export type GuiCall = (method: string, params: unknown) => Promise<unknown>;

/** サーバーがGUIへ回す呼び出しの名前 */
export const GUI_METHODS = {
  customViews: "gui.customViews",
  activateWindow: "gui.activateWindow",
  browserNavigate: "gui.browser.navigate",
  browserReload: "gui.browser.reload",
  browserGetText: "gui.browser.getText",
  browserGetHtml: "gui.browser.getHtml",
  browserGetUrl: "gui.browser.getUrl",
  fontSize: "gui.fontSize",
  notify: "gui.notify",
  keybindings: "gui.keybindings",
  configSummary: "gui.configSummary",
  sidebarView: "gui.sidebarView",
  revealHoverButton: "gui.revealHoverButton",
  statusBarRefresh: "gui.statusBar.refresh",
  statusBarToggle: "gui.statusBar.toggle",
} as const;

type FontSizeAction = "increase" | "decrease" | "reset";

/** サーバー側: GUIの機能を、attach中のGUIへの呼び出しで組み立てる */
export function remoteGuiFeatures(call: GuiCall): GuiFeatures {
  // 結果の形はGUI側（guiFeatureHandlers）が同じリポジトリで揃えているので、確かめずに渡す
  const ask = <T>(method: string, params: unknown = null) => call(method, params) as Promise<T>;
  const browserBridge: BrowserBridge = {
    navigate: (tabId, url) => ask(GUI_METHODS.browserNavigate, { tabId, url }),
    reload: (tabId, hard) => ask(GUI_METHODS.browserReload, { tabId, hard }),
    getText: (tabId) => ask(GUI_METHODS.browserGetText, { tabId }),
    getHtml: (tabId) => ask(GUI_METHODS.browserGetHtml, { tabId }),
    getUrl: (tabId) => ask(GUI_METHODS.browserGetUrl, { tabId }),
  };
  return {
    getCustomViews: () => ask(GUI_METHODS.customViews),
    async activateWindow(windowId) {
      // 前面化はモデルを変えた後に添えるだけなので、出すウィンドウが無ければ何もしない
      try {
        await call(GUI_METHODS.activateWindow, { windowId: windowId ?? null });
      } catch (err) {
        if (!(err instanceof GuiUnavailableError)) throw err;
      }
    },
    browserBridge,
    increaseFontSize: () => ask(GUI_METHODS.fontSize, { action: "increase" }),
    decreaseFontSize: () => ask(GUI_METHODS.fontSize, { action: "decrease" }),
    resetFontSize: () => ask(GUI_METHODS.fontSize, { action: "reset" }),
    sendNotification: (opts) => ask(GUI_METHODS.notify, opts),
    listKeybindings: () => ask(GUI_METHODS.keybindings),
    getConfigSummary: () => ask(GUI_METHODS.configSummary),
    setSidebarView: (viewId, windowId) => ask(GUI_METHODS.sidebarView, { viewId, windowId }),
    revealHoverButton: (tabId, position) => ask(GUI_METHODS.revealHoverButton, { tabId, position }),
    statusBarOps: {
      refresh: (itemId) => ask(GUI_METHODS.statusBarRefresh, { itemId: itemId ?? null }),
      toggle: (visible) => ask(GUI_METHODS.statusBarToggle, { visible: visible ?? null }),
    },
  };
}

function fields(params: unknown): Record<string, unknown> {
  return typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {};
}

/** nullを省略（undefined）へ戻す。JSONにundefinedは載らないため、呼ぶ側はnullで送る */
function optional<T>(value: unknown): T | undefined {
  return value === null ? undefined : (value as T);
}

/** GUI側: サーバーから回ってきた呼び出しに、手元の機能で答えるハンドラー */
export function guiFeatureHandlers(
  features: GuiFeatures,
): Record<string, (params: unknown) => Promise<unknown>> {
  const { browserBridge, statusBarOps } = features;
  const tabIdOf = (params: unknown) => fields(params)["tabId"] as TabId;
  return {
    [GUI_METHODS.customViews]: async () => features.getCustomViews(),
    [GUI_METHODS.activateWindow]: async (params) => {
      await features.activateWindow(fields(params)["windowId"] as WindowId | null);
      return null;
    },
    [GUI_METHODS.browserNavigate]: async (params) =>
      browserBridge.navigate(tabIdOf(params), fields(params)["url"] as string),
    [GUI_METHODS.browserReload]: async (params) =>
      browserBridge.reload(tabIdOf(params), fields(params)["hard"] === true),
    [GUI_METHODS.browserGetText]: async (params) => browserBridge.getText(tabIdOf(params)),
    [GUI_METHODS.browserGetHtml]: async (params) => browserBridge.getHtml(tabIdOf(params)),
    [GUI_METHODS.browserGetUrl]: async (params) => browserBridge.getUrl(tabIdOf(params)),
    [GUI_METHODS.fontSize]: async (params) => {
      const action = fields(params)["action"] as FontSizeAction;
      if (action === "increase") return features.increaseFontSize();
      if (action === "decrease") return features.decreaseFontSize();
      return features.resetFontSize();
    },
    [GUI_METHODS.notify]: async (params) => {
      await features.sendNotification(params as NiwaNotifyOptions);
      return null;
    },
    [GUI_METHODS.keybindings]: async () => features.listKeybindings(),
    [GUI_METHODS.configSummary]: async () => features.getConfigSummary(),
    [GUI_METHODS.sidebarView]: async (params) => {
      const p = fields(params);
      await features.setSidebarView(p["viewId"] as string, p["windowId"] as WindowId | null);
      return null;
    },
    [GUI_METHODS.revealHoverButton]: async (params) => {
      await features.revealHoverButton(
        tabIdOf(params),
        fields(params)["position"] as HoverButtonPosition | null,
      );
      return null;
    },
    [GUI_METHODS.statusBarRefresh]: async (params) =>
      statusBarOps.refresh(optional<string>(fields(params)["itemId"])),
    [GUI_METHODS.statusBarToggle]: async (params) =>
      statusBarOps.toggle(optional<boolean>(fields(params)["visible"])),
  };
}
