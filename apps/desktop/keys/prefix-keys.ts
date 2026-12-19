// 設定のキーバインド（tmux風のprefixと2打目、prefix無しの直接ショートカット）をnshのキーへ割り当てる。
// コアのcreateKeybindResolverと同じ振る舞いを、キーを打つたびに表を引く代わりに
// 「今効くキーだけを割り当てる」形で作る。nshは割り当てたキーしか知らせないため。
//
// - prefixを押すと2打目の表を割り当て、端末へは何も送らない（打った文字はペインが`holdInput`で止める）
// - 2打目の表に無いキー・Escapeは待ちをやめるだけ。もう一度prefixを押すとprefix自体を端末へ送る
// - repeatのバインドを押した後は、repeatTimeoutMsのあいだrepeatのバインドだけprefix無しで押せる

import type { CompiledBindingEntry, CompiledKeybindings } from "@niwaterm/config";
import {
  bindingTargetToTileCommand,
  type TileCommand,
} from "../../../packages/core/tile-keybindings";
import { isSymbol, toKeystroke } from "./keystroke";

export interface PrefixKeysOptions {
  compiled: CompiledKeybindings;
  /** `keystroke`を押したら`handler`を呼ぶよう割り当て、外す関数を返す。割り当てられないキーは例外 */
  bind(keystroke: string, handler: () => void): () => void;
  run(command: TileCommand): void;
  /** 待ち中にもう一度prefixを押した（prefix自体を端末へ送る） */
  sendPrefix(): void;
  /** 2打目を待ち始めた・やめた */
  onAwaitingChange(awaiting: boolean): void;
  log(message: string): void;
}

export interface PrefixKeys {
  /**
   * 2打目を待つ間に、割り当てたキーに当たらない文字・キーが打たれた。`text`は打たれた文字（文字を伴わない
   * キーはnull）で、2打目の表にある記号ならそのコマンドを行い、無ければ待ちをやめる
   */
  heldKey(text: string | null): void;
  /** 待ちとrepeatをやめる（フォーカスが外れたときなど） */
  reset(): void;
  dispose(): void;
}

interface Binding {
  keystroke: string;
  entry: CompiledBindingEntry;
}

/** 2打目の表を、nshのキーストロークの一覧にする。同じキーストロークになるものは先のものを使う */
function secondKeyBindings(compiled: CompiledKeybindings): Binding[] {
  const seen = new Set<string>();
  const out: Binding[] = [];
  for (const [canonical, entry] of compiled.bindings) {
    // canonicalizeSecondKeyの形（"<shift><alt>:<key>"）
    const match = /^([01])([01]):(.+)$/u.exec(canonical);
    if (!match) continue;
    const keystroke = toKeystroke({
      shift: match[1] === "1",
      alt: match[2] === "1",
      key: match[3] ?? "",
    });
    if (seen.has(keystroke)) continue;
    seen.add(keystroke);
    out.push({ keystroke, entry });
  }
  return out;
}

/**
 * 2打目の表のうち、記号1文字のキーを打たれた文字で引く表。macOSのnshはキーをShift無しで打てる文字で
 * 名付けるが、JIS配列の`:`・`@`・`^`のようにUS配列でShiftが要る文字は`keymap.bind`が受け付けず、
 * キーとしては割り当てられない
 */
function secondKeySymbols(compiled: CompiledKeybindings): Map<string, CompiledBindingEntry> {
  const out = new Map<string, CompiledBindingEntry>();
  for (const [canonical, entry] of compiled.bindings) {
    const match = /^[01]0:(.+)$/u.exec(canonical);
    const key = match?.[1] ?? "";
    if (isSymbol(key) && !out.has(key)) out.set(key, entry);
  }
  return out;
}

/** 直接ショートカットの表を、nshのキーストロークの一覧にする */
function directBindings(compiled: CompiledKeybindings): Binding[] {
  const out: Binding[] = [];
  for (const [canonical, entry] of compiled.direct) {
    // canonicalizeParsedの形（"<cmd><ctrl><shift><alt>:<key>"）
    const match = /^([01])([01])([01])([01]):(.+)$/u.exec(canonical);
    if (!match) continue;
    out.push({
      keystroke: toKeystroke({
        cmd: match[1] === "1",
        ctrl: match[2] === "1",
        shift: match[3] === "1",
        alt: match[4] === "1",
        key: match[5] ?? "",
      }),
      entry,
    });
  }
  return out;
}

export function createPrefixKeys(options: PrefixKeysOptions): PrefixKeys {
  const { compiled } = options;
  const second = secondKeyBindings(compiled);
  const symbols = secondKeySymbols(compiled);
  const repeatable = second.filter((b) => b.entry.repeat);
  let awaiting = false;
  let secondOff: (() => void)[] = [];
  let repeatOff: (() => void)[] = [];
  let repeatTimer: ReturnType<typeof setTimeout> | null = null;
  const failed = new Set<string>();

  function tryBind(keystroke: string, handler: () => void): (() => void) | null {
    try {
      return options.bind(keystroke, handler);
    } catch (err) {
      // 同じキーを何度も割り当て直すので、知らせるのは1回だけにする
      if (!failed.has(keystroke)) {
        failed.add(keystroke);
        options.log(`キー${keystroke}を割り当てられません: ${String(err)}`);
      }
      return null;
    }
  }

  function bindAll(list: Binding[], onPress: (b: Binding) => void): (() => void)[] {
    const offs: (() => void)[] = [];
    for (const b of list) {
      const off = tryBind(b.keystroke, () => onPress(b));
      if (off) offs.push(off);
    }
    return offs;
  }

  function unbind(offs: (() => void)[]): void {
    for (const off of offs) off();
  }

  function stopRepeat(): void {
    if (repeatTimer !== null) clearTimeout(repeatTimer);
    repeatTimer = null;
    unbind(repeatOff);
    repeatOff = [];
  }

  function stopAwaiting(): void {
    if (!awaiting) return;
    awaiting = false;
    unbind(secondOff);
    secondOff = [];
    options.onAwaitingChange(false);
  }

  function startRepeat(): void {
    if (repeatTimer !== null) clearTimeout(repeatTimer);
    repeatTimer = setTimeout(stopRepeat, compiled.repeatTimeoutMs);
    if (repeatOff.length > 0) return;
    repeatOff = bindAll(repeatable, (b) => {
      startRepeat();
      options.run(bindingTargetToTileCommand(b.entry.target));
    });
  }

  function pressSecond(entry: CompiledBindingEntry): void {
    stopAwaiting();
    if (entry.repeat) startRepeat();
    options.run(bindingTargetToTileCommand(entry.target));
  }

  function pressPrefix(): void {
    if (awaiting) {
      stopAwaiting();
      options.sendPrefix();
      return;
    }
    stopRepeat();
    awaiting = true;
    secondOff = bindAll(second, (b) => pressSecond(b.entry));
    if (!second.some((b) => b.keystroke === "escape")) {
      const off = tryBind("escape", stopAwaiting);
      if (off) secondOff.push(off);
    }
    options.onAwaitingChange(true);
  }

  const fixedOff: (() => void)[] = [];
  if (compiled.prefix !== null) {
    const off = tryBind(toKeystroke(compiled.prefix), pressPrefix);
    if (off) fixedOff.push(off);
  }
  fixedOff.push(
    ...bindAll(directBindings(compiled), (b) => {
      options.run(bindingTargetToTileCommand(b.entry.target));
    }),
  );

  return {
    heldKey(text) {
      const entry = awaiting && text !== null ? symbols.get(text) : undefined;
      if (entry) pressSecond(entry);
      else stopAwaiting();
    },
    reset() {
      stopAwaiting();
      stopRepeat();
    },
    dispose() {
      stopAwaiting();
      stopRepeat();
      unbind(fixedOff);
    },
  };
}
