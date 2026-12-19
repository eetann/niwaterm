import { expect, test } from "nsh/test";
import { compileKeybindings } from "../../../packages/config/src/keybindings";
import type { TileCommand } from "../../../packages/core/tile-keybindings";
import { createPrefixKeys } from "./prefix-keys";

function setup() {
  const bound = new Map<string, () => void>();
  const ran: TileCommand[] = [];
  const awaiting: boolean[] = [];
  let prefixSent = 0;
  const keys = createPrefixKeys({
    compiled: compileKeybindings({
      prefix: "ctrl+b",
      bindings: {
        d: "split-vertical",
        "%": "split-horizontal",
        left: { target: "resize-left", repeat: true },
      },
      direct: { "ctrl+shift+c": "copy-selection" },
      repeatTimeoutMs: 60_000,
    }),
    bind(keystroke, handler) {
      bound.set(keystroke, handler);
      return () => bound.delete(keystroke);
    },
    run: (command) => ran.push(command),
    sendPrefix: () => prefixSent++,
    onAwaitingChange: (value) => awaiting.push(value),
    log: () => {},
  });
  const press = (keystroke: string) => {
    const handler = bound.get(keystroke);
    if (!handler) throw new Error(`${keystroke}は割り当てられていません`);
    handler();
  };
  return { keys, bound, ran, awaiting, press, prefixSent: () => prefixSent };
}

test("prefixの後の2打目でコマンドを実行し、2打目の割り当てを外す", () => {
  const s = setup();
  expect(s.bound.has("d")).toBe(false);
  s.press("ctrl+b");
  expect(s.awaiting).toEqual([true]);
  s.press("shift+5");
  expect(s.ran).toEqual([{ type: "split", orientation: "horizontal" }]);
  expect(s.awaiting).toEqual([true, false]);
  expect(s.bound.has("d")).toBe(false);
});

test("直接ショートカットはprefix無しで効く", () => {
  const s = setup();
  s.press("ctrl+shift+c");
  expect(s.ran).toEqual([{ type: "copySelection" }]);
});

test("表に無いキーとEscapeは待ちをやめるだけ", () => {
  const s = setup();
  s.press("ctrl+b");
  s.keys.heldKey(null);
  expect(s.awaiting).toEqual([true, false]);
  s.press("ctrl+b");
  s.press("escape");
  expect(s.awaiting).toEqual([true, false, true, false]);
  expect(s.ran).toEqual([]);
});

test("キーとして割り当てられない記号は、打たれた文字で2打目の表を引く", () => {
  const s = setup();
  s.press("ctrl+b");
  s.keys.heldKey("%");
  expect(s.ran).toEqual([{ type: "split", orientation: "horizontal" }]);
  expect(s.awaiting).toEqual([true, false]);
  // 待っていないときに届いた文字では何もしない
  s.keys.heldKey("%");
  expect(s.ran.length).toBe(1);
  // 表に無い記号・英字は待ちをやめるだけ
  s.press("ctrl+b");
  s.keys.heldKey("@");
  s.press("ctrl+b");
  s.keys.heldKey("d");
  expect(s.ran.length).toBe(1);
  expect(s.awaiting).toEqual([true, false, true, false, true, false]);
});

test("待ち中にもう一度prefixを押すとprefixを端末へ送る", () => {
  const s = setup();
  s.press("ctrl+b");
  s.press("ctrl+b");
  expect(s.prefixSent()).toBe(1);
  expect(s.awaiting).toEqual([true, false]);
});

test("repeatのバインドの後はprefix無しで続けて押せる", () => {
  const s = setup();
  s.press("ctrl+b");
  s.press("left");
  s.press("left");
  expect(s.ran).toEqual([
    { type: "resize", direction: "left" },
    { type: "resize", direction: "left" },
  ]);
  expect(s.bound.has("d")).toBe(false);
  s.keys.reset();
  expect(s.bound.has("left")).toBe(false);
});

test("disposeで全部の割り当てを外す", () => {
  const s = setup();
  s.press("ctrl+b");
  s.keys.dispose();
  expect([...s.bound.keys()]).toEqual([]);
});
