// 設定のキーバインドをアプリへ割り当てる。設定を読み直したら割り当て直す。

import { Clipboard, effect, keymap, signal } from "nsh";
import { copyToClipboard } from "../terminal/clipboard";
import type { KeybindAction, ParsedKeyBinding } from "@niwaterm/config";
import { compileKeybindings } from "../../../packages/config/src/keybindings";
import {
  actionToTileCommand,
  keyBodyFromEvent,
  type KeyboardEventLike,
} from "../../../packages/core/tile-keybindings";
import { keyToBytes } from "../../../packages/core/key-to-bytes";
import type { StatusBarOps } from "../../../packages/core/ipc-handler";
import type { UiRequest } from "../layout/BoardDialogs";
import type { SidebarState } from "../ui/sidebar-state";
import type { AppConfig } from "../config/app-config";
import type { AppState } from "../layout/app-state";
import { rowsOf, selectedTextOf } from "../terminal/session";
import { bindHintKeys, collectHintTargets, enterHints, hintActive } from "../ui/hint-mode";
import { useCopyModeKeys } from "./copy-mode-keys";
import { toKeystroke } from "./keystroke";
import { createPrefixKeys, type PrefixKeys } from "./prefix-keys";
import { runTileCommand, type CommandTarget } from "./run-command";

export interface Keybindings {
  /** prefixキーの後の2打目を待っているか */
  awaiting: () => boolean;
  /**
   * 端末が`holdInput`で止めた文字・キーが打たれた。2打目を待つ間なら、
   * 2打目の表にある記号ならそのコマンドを行い、無ければ待ちをやめる。コピーモードの検索欄に入力中なら確定した文字（`text`）を検索文字列へ足す
   */
  heldKey(text: string | null): void;
  /** 2打目の待ちとrepeatをやめる。ウィンドウのフォーカスが外れたときに呼ぶ（戻ったときの最初のキーを食わないため） */
  reset(): void;
  /** キーを介さずにアクションを行う（サイドバーのツールバーのボタンなど） */
  runAction(action: KeybindAction): void;
  /**
   * ブラウザタブのページから転送されたキーを、アプリで押したのと同じに扱う。WebViewにフォーカスが
   * ある間はアプリのキーの割り当てが効かないため、ページがprefixと2打目を横取りして送ってくる
   */
  feedKey(e: KeyboardEventLike): void;
  /** 設定のprefix。ページへ入れるキー転送のスクリプトが使う */
  prefix(): ParsedKeyBinding | null;
}

/**
 * `quit`はquit-app（状態を保存してアプリを終える）、`renameTab`はrename-tab（名前の入力欄を開く）、
 * `openCommandPalette`はcommand-paletteで呼ぶ
 */
/** キーバインドが触る、ウィンドウとその上のダイアログの操作 */
export interface KeybindingWindowOps {
  quit(): void;
  openUi(request: UiRequest): void;
  newWindow(): void;
  closeWindow(): void;
  openRemoteAccess(): void;
  closeRemoteAccess(): void;
  setServerAutostart(enabled: boolean): void;
}

export function useKeybindings(
  app: AppState,
  config: AppConfig,
  window: KeybindingWindowOps,
  statusBar: StatusBarOps,
  sidebar: SidebarState,
): Keybindings {
  const log = (message: string) => console.log(`[keys] ${message}`);
  const awaiting = signal(false);
  const sessionOf = (tabId: string): number | null => app.view().sessionIds[tabId] ?? null;
  const target: CommandTarget = {
    manager: app.manager,
    increaseFontSize: () => void config.increaseFontSize(),
    decreaseFontSize: () => void config.decreaseFontSize(),
    resetFontSize: () => void config.resetFontSize(),
    runKeybindHandler: (id) => config.resolved().runKeybindHandler(id),
    selectedText: (tabId) => {
      const id = sessionOf(tabId);
      return id === null ? null : selectedTextOf(id);
    },
    visibleRows: (tabId) => {
      const id = sessionOf(tabId);
      return id === null ? null : rowsOf(id);
    },
    readClipboard: () => Clipboard.readText(),
    writeClipboard: (text) => copyToClipboard(text),
    // フォーカス中のウィンドウに確認ダイアログを出す
    confirm: (title, description) =>
      new Promise((resolve) =>
        window.openUi({
          kind: "confirm",
          request: { title, description, danger: true },
          onResult: (checked) => resolve(checked !== null),
        }),
      ),
    quit: window.quit,
    reloadConfig: () => config.reload(),
    jumpHint: () => {
      enterHints(collectHintTargets({ app, sidebarVisible: sidebar.visible }));
    },
    openUi: window.openUi,
    newWindow: window.newWindow,
    closeWindow: window.closeWindow,
    openRemoteAccess: window.openRemoteAccess,
    closeRemoteAccess: window.closeRemoteAccess,
    setServerAutostart: window.setServerAutostart,
    statusBar,
    sidebar,
    browserDefaultUrl: () => config.resolved().browser.defaultUrl,
    firstCustomViewUrl: () => config.resolved().customViews[0]?.url ?? null,
    log,
  };

  let current: PrefixKeys | null = null;
  // 今割り当てているキーと、その処理。ページから転送されたキーを同じ処理へ回すため
  const bound = new Map<string, () => void>();
  effect(() => {
    const compiled = compileKeybindings(config.resolved().keybindings);
    const keys = createPrefixKeys({
      compiled,
      // 端末の入力欄が自分で割り当てたキー（矢印・Ctrl+文字）より先に取る
      bind: (keystroke, handler) => {
        const unbind = keymap.bind(keystroke, () => handler(), {
          when: "always",
          overFocused: true,
        });
        bound.set(keystroke, handler);
        return () => {
          unbind();
          if (bound.get(keystroke) === handler) bound.delete(keystroke);
        };
      },
      run: (command) => runTileCommand(command, target),
      sendPrefix: () => {
        const prefix = compiled.prefix;
        const tileId = app.manager.getFocusedTileId();
        const tabId = tileId === null ? null : app.manager.getActiveTabId(tileId);
        if (prefix === null || tabId === null) return;
        const bytes = keyToBytes({
          key: prefix.key,
          metaKey: prefix.cmd,
          ctrlKey: prefix.ctrl,
          altKey: prefix.alt,
          shiftKey: prefix.shift,
        });
        if (bytes !== null) app.manager.handleInput(tabId, bytes);
      },
      onAwaitingChange: (value) => awaiting.set(value),
      log,
    });
    current = keys;
    return () => {
      keys.dispose();
      if (current === keys) current = null;
    };
  });

  effect(() => {
    if (!hintActive()) return;
    return bindHintKeys();
  });

  const copyModeKeys = useCopyModeKeys({
    app,
    config,
    awaiting,
    prefixKeystroke: () => {
      const prefix = compileKeybindings(config.resolved().keybindings).prefix;
      return prefix === null ? null : toKeystroke(prefix);
    },
    log,
  });

  return {
    awaiting,
    heldKey: (text) => {
      if (awaiting()) {
        current?.heldKey(text);
        return;
      }
      if (text !== null) copyModeKeys.typeText(text);
    },
    reset: () => current?.reset(),
    runAction: (action) => runTileCommand(actionToTileCommand(action), target),
    feedKey: (e) => {
      const keystroke = toKeystroke({
        cmd: e.metaKey,
        ctrl: e.ctrlKey,
        alt: e.altKey,
        shift: e.shiftKey,
        key: keyBodyFromEvent(e),
      });
      // 待ち中にもう一度prefixが来たら、ページがそのキーをそのまま受け取っている（tmuxのsend-prefix）。
      // 端末へprefixを送る割り当ては使わず、待ちをやめるだけにする
      const prefix = compileKeybindings(config.resolved().keybindings).prefix;
      if (awaiting() && prefix !== null && keystroke === toKeystroke(prefix)) {
        current?.reset();
        return;
      }
      const handler = bound.get(keystroke);
      if (handler) handler();
      else if (awaiting()) current?.heldKey(null);
    },
    prefix: () => compileKeybindings(config.resolved().keybindings).prefix,
  };
}
