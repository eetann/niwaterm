import { describe, expect, test } from "nsh/test";
import { setLayoutKeystroke, toKeystroke } from "./keystroke";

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

describe("キーボード配列", () => {
  /** JIS配列で記号を打つキー（US配列での名前） */
  const JIS: Record<string, string> = {
    ":": ";",
    ";": "plus",
    "@": "`",
    "`": "shift+`",
    "+": "shift+;",
  };

  test("記号は実際の配列でそれを打つキーへ割り当てる", () => {
    setLayoutKeystroke((symbol) => JIS[symbol] ?? null);
    try {
      expect(toKeystroke({ shift: false, key: ":" })).toBe(";");
      expect(toKeystroke({ shift: false, key: "`" })).toBe("shift+`");
      // ページから転送されたキーも、Shiftを押した記号として同じ割り当てに届く
      expect(toKeystroke({ shift: true, key: "+" })).toBe("shift+;");
      // 配列から引けない記号はUS配列のキーとして扱う
      expect(toKeystroke({ shift: false, key: "%" })).toBe("shift+5");
      // 英字は配列を引かない
      expect(toKeystroke({ ctrl: true, shift: false, key: "b" })).toBe("ctrl+b");
    } finally {
      setLayoutKeystroke(() => null);
    }
  });
});
