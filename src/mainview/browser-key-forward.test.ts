import { describe, expect, test } from "bun:test";
import { compileKeybindings, type KeyBindingString, parseKeyBindingString } from "@niwaterm/config";
import {
  type BrowserKeyForwardMessage,
  buildBrowserKeyForwardScript,
  parseBrowserKeyForwardMessage,
} from "./browser-key-forward";
import { createKeybindResolver, type KeyboardEventLike } from "../core/tile-keybindings";

interface FakeKeydown extends KeyboardEventLike {
  isComposing: boolean;
  keyCode: number;
  prevented: boolean;
  preventDefault(): void;
  stopImmediatePropagation(): void;
}

/** OOPIFのwindowを模したもの。スクリプトが登録したリスナと、ブリッジへ送られたメッセージを持つ */
function createFakePage() {
  const listeners = new Map<string, ((e: unknown) => void)[]>();
  const posted: BrowserKeyForwardMessage[] = [];
  const win: Record<string, unknown> = {
    addEventListener(type: string, fn: (e: unknown) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    __electrobunEventBridge: {
      postMessage(raw: string) {
        const payload = (JSON.parse(raw) as { payload: { detail: string } }).payload;
        const message = parseBrowserKeyForwardMessage(payload.detail);
        if (message) posted.push(message);
      },
    },
  };
  const run = (script: string) => new Function("window", script)(win);
  // nshのWebViewのwindow.nsh.postMessageの送り先
  const setSink = (sink: (m: string) => void) => {
    win["nsh"] = { postMessage: sink };
  };
  const keydown = (k: string, opts: Partial<KeyboardEventLike> = {}): FakeKeydown => {
    const e: FakeKeydown = {
      key: k,
      code: "",
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      ...opts,
      isComposing: false,
      keyCode: 0,
      prevented: false,
      preventDefault() {
        e.prevented = true;
      },
      stopImmediatePropagation() {},
    };
    for (const fn of listeners.get("keydown") ?? []) fn(e);
    return e;
  };
  const blur = () => {
    for (const fn of listeners.get("blur") ?? []) fn({});
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { run, keydown, blur, flush, posted, listeners, setSink };
}

const ctrlS = parseKeyBindingString("ctrl+s");

describe("buildBrowserKeyForwardScript", () => {
  test("nshのWebViewでは、window.nsh.postMessageで送る", () => {
    const page = createFakePage();
    const raw: string[] = [];
    page.setSink((m) => raw.push(m));
    page.run(buildBrowserKeyForwardScript(ctrlS, "nsh"));
    const first = page.keydown("s", { ctrlKey: true, code: "KeyS" });
    expect(first.prevented).toBe(true);
    expect(raw.map((m) => parseBrowserKeyForwardMessage(m)?.kind)).toEqual(["keydown"]);
    // Electrobunのブリッジへは送らない
    expect(page.posted).toEqual([]);
  });

  test("prefixと2打目を横取りしてmainviewへ転送する", async () => {
    const page = createFakePage();
    page.run(buildBrowserKeyForwardScript(ctrlS));
    const first = page.keydown("s", { ctrlKey: true, code: "KeyS" });
    const second = page.keydown("h", { code: "KeyH" });
    await page.flush();
    expect(first.prevented).toBe(true);
    expect(second.prevented).toBe(true);
    expect(page.posted.map((m) => (m.kind === "keydown" ? m.event.key : m.kind))).toEqual([
      "s",
      "h",
    ]);
  });

  test("prefixでないキーは横取りせず、転送もしない", async () => {
    const page = createFakePage();
    page.run(buildBrowserKeyForwardScript(ctrlS));
    const e = page.keydown("s", { code: "KeyS" });
    await page.flush();
    expect(e.prevented).toBe(false);
    expect(page.posted).toEqual([]);
  });

  test("prefixを2回押すと2打目はページへ通す（mainviewにも知らせて待ち状態を揃える）", async () => {
    const page = createFakePage();
    page.run(buildBrowserKeyForwardScript(ctrlS));
    page.keydown("s", { ctrlKey: true, code: "KeyS" });
    const second = page.keydown("s", { ctrlKey: true, code: "KeyS" });
    const third = page.keydown("s", { ctrlKey: true, code: "KeyS" });
    await page.flush();
    expect(second.prevented).toBe(false);
    // 3打目は新しいprefixとして横取りされる
    expect(third.prevented).toBe(true);
    expect(page.posted).toHaveLength(3);
  });

  test("待ち中の修飾キー単体は待ち状態を崩さない", async () => {
    const page = createFakePage();
    page.run(buildBrowserKeyForwardScript(ctrlS));
    page.keydown("s", { ctrlKey: true, code: "KeyS" });
    page.keydown("Shift", { shiftKey: true });
    const second = page.keydown("D", { shiftKey: true, code: "KeyD" });
    await page.flush();
    expect(second.prevented).toBe(true);
    expect(page.posted).toHaveLength(2);
  });

  test("待ち中にページがフォーカスを失うとresetを送る", async () => {
    const page = createFakePage();
    page.run(buildBrowserKeyForwardScript(ctrlS));
    page.keydown("s", { ctrlKey: true, code: "KeyS" });
    page.blur();
    const next = page.keydown("h", { code: "KeyH" });
    await page.flush();
    expect(next.prevented).toBe(false);
    expect(page.posted.at(-1)).toEqual({ kind: "reset" });
  });

  test("入れ直すとリスナを増やさずprefixだけ差し替える", async () => {
    const page = createFakePage();
    page.run(buildBrowserKeyForwardScript(ctrlS));
    page.run(buildBrowserKeyForwardScript(parseKeyBindingString("ctrl+b")));
    expect(page.listeners.get("keydown")).toHaveLength(1);
    expect(page.keydown("s", { ctrlKey: true, code: "KeyS" }).prevented).toBe(false);
    expect(page.keydown("b", { ctrlKey: true, code: "KeyB" }).prevented).toBe(true);
  });

  test("prefixがnullなら何も横取りしない", () => {
    const page = createFakePage();
    page.run(buildBrowserKeyForwardScript(null));
    expect(page.keydown("b", { ctrlKey: true, code: "KeyB" }).prevented).toBe(false);
  });
});

describe("ページ内のprefix判定がkeybindResolverと一致する", () => {
  const prefixes: KeyBindingString[] = [
    "ctrl+b",
    "ctrl+s",
    "alt+n",
    "cmd+shift+d",
    "ctrl+]",
    "ctrl+`",
    "ctrl+|",
  ];
  const events: Partial<KeyboardEventLike>[] = [
    { key: "b", code: "KeyB", ctrlKey: true },
    { key: "B", code: "KeyB", ctrlKey: true, shiftKey: true },
    { key: "s", code: "KeyS", ctrlKey: true },
    { key: "s", code: "KeyS", metaKey: true },
    // macOSのOption+Nはデッドキーになり、e.keyが元の文字にならない
    { key: "Dead", code: "KeyN", altKey: true },
    { key: "n", code: "KeyN", altKey: true, ctrlKey: true },
    { key: "D", code: "KeyD", metaKey: true, shiftKey: true },
    { key: "d", code: "KeyD", metaKey: true },
    { key: "]", code: "BracketRight", ctrlKey: true },
    { key: "}", code: "BracketRight", ctrlKey: true, shiftKey: true },
    { key: "`", code: "Backquote", ctrlKey: true },
    // Shiftで打つ記号はShiftの有無を問わずに一致させる
    { key: "|", code: "Backslash", ctrlKey: true, shiftKey: true },
    { key: "|", code: "IntlYen", ctrlKey: true },
  ];

  for (const binding of prefixes) {
    test(binding, () => {
      const parsed = parseKeyBindingString(binding);
      const page = createFakePage();
      page.run(buildBrowserKeyForwardScript(parsed));
      for (const opts of events) {
        const ev: KeyboardEventLike = {
          key: "",
          code: "",
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
          ...opts,
        };
        const resolver = createKeybindResolver(
          compileKeybindings({ prefix: binding, bindings: {}, direct: {} }),
        );
        const expected = resolver.handleKeydown(ev).kind === "consumed";
        const pageEvent = page.keydown(ev.key, ev);
        // 一致したら待ち状態に入るので、次の判定のために2打目で抜けておく
        if (pageEvent.prevented) page.keydown("Escape");
        expect({ ev, matched: pageEvent.prevented }).toEqual({ ev, matched: expected });
      }
    });
  }
});

describe("parseBrowserKeyForwardMessage", () => {
  test("キー転送以外のhost-messageはnull", () => {
    expect(parseBrowserKeyForwardMessage(JSON.stringify({ requestId: "x", ok: true }))).toBe(null);
    expect(parseBrowserKeyForwardMessage("not json")).toBe(null);
    expect(parseBrowserKeyForwardMessage({ requestId: "x" })).toBe(null);
  });

  test("パース済みのオブジェクトで届いたdetailも受け取る", () => {
    expect(parseBrowserKeyForwardMessage({ niwatermKey: { kind: "reset" } })).toEqual({
      kind: "reset",
    });
  });

  test("keydownは必要なフィールドだけを取り出す", () => {
    const detail = JSON.stringify({
      niwatermKey: {
        kind: "keydown",
        event: {
          key: "s",
          code: "KeyS",
          metaKey: false,
          ctrlKey: true,
          altKey: false,
          shiftKey: false,
          extra: 1,
        },
      },
    });
    expect(parseBrowserKeyForwardMessage(detail)).toEqual({
      kind: "keydown",
      event: {
        key: "s",
        code: "KeyS",
        metaKey: false,
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
      },
    });
  });

  test("フィールドの型が違うkeydownはnull", () => {
    const detail = JSON.stringify({ niwatermKey: { kind: "keydown", event: { key: 1 } } });
    expect(parseBrowserKeyForwardMessage(detail)).toBe(null);
  });
});
