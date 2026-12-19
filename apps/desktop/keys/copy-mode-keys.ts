// コピーモード中のキー。nshは割り当てたキーしか知らせないため、フォーカス中のタブがコピーモードの
// 間だけ、文字キー・名前付きのキー・Ctrl+文字をまとめて割り当て、コアのコピーモードへ回す。
// 端末はそのあいだ`holdInput`で打った文字を送らない（BoardViewがコピーモードを見て止める）。

import { compileCopyModeKeymap, type CompiledCopyModeKeymap } from "@niwaterm/config";
import type { CopyModeKey } from "../../../packages/core/copy-mode";
import { computed, effect, keymap, untracked } from "nsh";
import {
  copyModeTextFromEvent,
  keyboardEventToCopyModeKeys,
  type KeyboardEventLike,
} from "../../../packages/core/tile-keybindings";
import type { AppConfig } from "../config/app-config";
import type { AppState } from "../layout/app-state";
import { copyModeStatuses } from "../terminal/session";
import { toKeystroke } from "./keystroke";

/** US配列のShift無しの記号と、Shiftを押して打つ記号 */
const SYMBOL_PAIRS: [string, string][] = [
  ["1", "!"],
  ["2", "@"],
  ["3", "#"],
  ["4", "$"],
  ["5", "%"],
  ["6", "^"],
  ["7", "&"],
  ["8", "*"],
  ["9", "("],
  ["0", ")"],
  ["-", "_"],
  ["=", "+"],
  ["[", "{"],
  ["]", "}"],
  ["\\", "|"],
  [";", ":"],
  ["'", '"'],
  [",", "<"],
  [".", ">"],
  ["/", "?"],
  ["`", "~"],
];

const NAMED_KEYS: [string, string][] = [
  ["escape", "Escape"],
  ["enter", "Enter"],
  ["backspace", "Backspace"],
  ["up", "ArrowUp"],
  ["down", "ArrowDown"],
  ["left", "ArrowLeft"],
  ["right", "ArrowRight"],
  ["home", "Home"],
  ["end", "End"],
  ["pageup", "PageUp"],
  ["pagedown", "PageDown"],
];

export interface CopyModeKeyEntry {
  keystroke: string;
  event: KeyboardEventLike;
}

function keyEvent(key: string, mods: { ctrl?: boolean; shift?: boolean } = {}): KeyboardEventLike {
  return {
    key,
    code: "",
    ctrlKey: mods.ctrl ?? false,
    shiftKey: mods.shift ?? false,
    altKey: false,
    metaKey: false,
  };
}

/** コピーモード中に割り当てるキーと、そのキーを打ったときのkeydown相当 */
export function copyModeKeyEntries(): CopyModeKeyEntry[] {
  const out: CopyModeKeyEntry[] = [];
  for (let c = 97; c <= 122; c++) {
    const ch = String.fromCharCode(c);
    out.push({ keystroke: toKeystroke({ shift: false, key: ch }), event: keyEvent(ch) });
    out.push({
      keystroke: toKeystroke({ shift: true, key: ch }),
      event: keyEvent(ch.toUpperCase(), { shift: true }),
    });
    out.push({
      keystroke: toKeystroke({ ctrl: true, shift: false, key: ch }),
      event: keyEvent(ch, { ctrl: true }),
    });
  }
  for (const [plain, shifted] of SYMBOL_PAIRS) {
    out.push({ keystroke: toKeystroke({ shift: false, key: plain }), event: keyEvent(plain) });
    out.push({
      keystroke: toKeystroke({ shift: false, key: shifted }),
      event: keyEvent(shifted, { shift: true }),
    });
  }
  out.push({ keystroke: "ctrl+[", event: keyEvent("[", { ctrl: true }) });
  out.push({ keystroke: "space", event: keyEvent(" ") });
  for (const [name, key] of NAMED_KEYS) {
    out.push({ keystroke: name, event: keyEvent(key) });
  }
  return out;
}

export interface CopyModeKeysOptions {
  app: AppState;
  config: AppConfig;
  /** prefixの2打目を待っている間。そのあいだはprefixの表に任せる */
  awaiting: () => boolean;
  /** prefixキー自体のキーストローク。コピーモードの表よりprefixを優先する */
  prefixKeystroke: () => string | null;
  log(message: string): void;
}

/** フォーカス中のタブ（ポップアップを出していればそのタブ）のid */
function focusedTabId(app: AppState): string | null {
  const v = app.view();
  if (v.popup?.visible) return v.popup.tabId;
  const tileId = app.manager.getFocusedTileId();
  return tileId === null ? null : app.manager.getActiveTabId(tileId);
}

export interface CopyModeKeys {
  /**
   * 端末の入力欄で確定した文字（IMEの確定など）を、検索文字列の入力中ならそこへ足す。
   * 割り当てたキーは固定の一覧なので、日本語のように一覧に無い文字はこの経路でしか届かない
   */
  typeText(text: string): void;
}

export function useCopyModeKeys(options: CopyModeKeysOptions): CopyModeKeys {
  const { app, config } = options;
  const entries = copyModeKeyEntries();
  let compiled: { source: unknown; keymap: CompiledCopyModeKeymap } | null = null;
  const keymapOf = (): CompiledCopyModeKeymap => {
    const keybindings = config.resolved().keybindings;
    if (compiled?.source !== keybindings) {
      compiled = { source: keybindings, keymap: compileCopyModeKeymap(keybindings) };
    }
    return compiled.keymap;
  };
  const failed = new Set<string>();

  // 割り当て直している間に打ったキーは落ちるので、出力や検索文字列の変化では割り当て直さず、
  // キーを回す先のタブが変わったときだけ割り当て直す
  const target = computed(() => {
    const tabId = focusedTabId(app);
    if (tabId === null || options.awaiting()) return null;
    const sessionId = app.view().sessionIds[tabId];
    if (typeof sessionId !== "number" || copyModeStatuses()[sessionId] === undefined) return null;
    return tabId;
  });

  const send = (tabId: string, key: CopyModeKey) => {
    app.manager.handleCopyModeKey(tabId, {
      key,
      keymap: keymapOf(),
      runHandler: (id) => {
        config
          .resolved()
          .runKeybindHandler(id)
          .catch((err: unknown) => options.log(`キーバインドの関数が失敗しました: ${String(err)}`));
      },
    });
  };

  effect(() => {
    const tabId = target();
    if (tabId === null) return;
    const prefix = untracked(options.prefixKeystroke);
    const offs: (() => void)[] = [];
    for (const entry of entries) {
      if (entry.keystroke === prefix) continue;
      const press = () =>
        send(tabId, {
          keys: keyboardEventToCopyModeKeys(entry.event),
          text: copyModeTextFromEvent(entry.event),
        });
      try {
        // 押しっぱなしでj・kなどを繰り返して選択範囲を広げられるよう、キーリピートでも発火させる
        offs.push(
          keymap.bind(entry.keystroke, press, { when: "always", overFocused: true, repeat: true }),
        );
      } catch (err) {
        if (!failed.has(entry.keystroke)) {
          failed.add(entry.keystroke);
          options.log(`コピーモードのキー${entry.keystroke}を割り当てられません: ${String(err)}`);
        }
      }
    }
    return () => {
      for (const off of offs) off();
    };
  });

  return {
    typeText(text) {
      const tabId = untracked(target);
      if (tabId === null) return;
      const sessionId = app.view().sessionIds[tabId];
      // 検索欄の外では文字を移動キーとして解釈させない（表を引かずに捨てる）
      if (typeof sessionId !== "number" || copyModeStatuses()[sessionId]?.searchPrompt == null) {
        return;
      }
      send(tabId, { keys: [], text });
    },
  };
}
