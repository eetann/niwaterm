import { describe, expect, test } from "nsh/test";
import { toKeystroke } from "./keystroke";

describe("toKeystroke", () => {
  test("修飾子をnshの順に並べる", () => {
    expect(toKeystroke({ ctrl: true, shift: true, key: "c" })).toBe("ctrl+shift+c");
    expect(toKeystroke({ cmd: true, alt: true, shift: false, key: "k" })).toBe("cmd+alt+k");
  });

  test("Shiftで打つ記号はShiftとShift無しのキーへ分ける", () => {
    expect(toKeystroke({ shift: false, key: "%" })).toBe("shift+5");
    expect(toKeystroke({ shift: false, key: ":" })).toBe("shift+;");
    expect(toKeystroke({ shift: true, key: '"' })).toBe("shift+'");
  });

  test("nshが別の名前で呼ぶキーを言い換える", () => {
    expect(toKeystroke({ shift: false, key: "=" })).toBe("plus");
    expect(toKeystroke({ shift: false, key: "-" })).toBe("minus");
    expect(toKeystroke({ shift: false, key: "+" })).toBe("shift+plus");
    expect(toKeystroke({ shift: true, key: "Up" })).toBe("shift+up");
  });
});
