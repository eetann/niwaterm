import { describe, expect, test } from "./testing";
import { shortcutLabelForAction } from "./shortcut-label";

describe("shortcutLabelForAction", () => {
  test("prefixと2打目を、各部の頭を大文字にして空白でつなぐ", () => {
    const config = { prefix: "ctrl+b", bindings: { c: "new-tab" } } as const;
    expect(shortcutLabelForAction(config, "new-tab")).toBe("Ctrl+B C");
  });

  test("prefixが無い・割り当てが無ければundefined", () => {
    expect(shortcutLabelForAction({ bindings: { c: "new-tab" } }, "new-tab")).toBeUndefined();
    expect(shortcutLabelForAction({ prefix: "ctrl+b", bindings: {} }, "new-tab")).toBeUndefined();
  });
});
