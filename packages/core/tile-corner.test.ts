import { describe, expect, test } from "./testing";
import { focusFrameInsets, tileContentInset, tileFrameInsets } from "./tile-corner";

describe("tileContentInset", () => {
  test("角張った四角・小さな丸みでは最小の2pxを保つ", () => {
    expect(tileContentInset(0)).toBe(2);
    expect(tileContentInset(2)).toBe(2);
  });

  test("丸みが大きいほど余白を広げる", () => {
    expect(tileContentInset(6)).toBe(3);
    expect(tileContentInset(12)).toBe(5);
  });

  test("中身の角が枠の内側の弧に収まる", () => {
    for (let r = 1; r <= 40; r++) {
      const p = tileContentInset(r);
      expect(Math.SQRT2 * Math.max(0, r - p)).toBeLessThanOrEqual(r - 1 + 1e-9);
    }
  });
});

describe("tileContentInset（枠の太さを指定）", () => {
  test("太い枠でも中身の角が枠の内側の弧に収まる", () => {
    for (let w = 1; w <= 8; w++) {
      for (let r = 0; r <= 40; r++) {
        const p = tileContentInset(r, w);
        expect(Math.SQRT2 * Math.max(0, r - p)).toBeLessThanOrEqual(Math.max(0, r - w) + 1e-9);
      }
    }
  });
});

describe("tileFrameInsets", () => {
  test("太さ1なら枠1pxと従来の余白のまま", () => {
    expect(tileFrameInsets(6, 1, true)).toEqual({ borderWidth: 1, padding: tileContentInset(6) });
    expect(tileFrameInsets(6, 1, false)).toEqual({ borderWidth: 1, padding: tileContentInset(6) });
  });

  test("フォーカス中だけ枠を太くし、枠と余白の合計はフォーカスの有無で変えない", () => {
    for (const r of [0, 6, 12]) {
      const focused = tileFrameInsets(r, 3, true);
      const unfocused = tileFrameInsets(r, 3, false);
      expect(focused.borderWidth).toBe(3);
      expect(unfocused.borderWidth).toBe(1);
      expect(focused.borderWidth + focused.padding).toBe(unfocused.borderWidth + unfocused.padding);
    }
  });
});

describe("focusFrameInsets", () => {
  test("フォーカス中だけ太い枠にし、太い枠の内側に指定の余白を残す", () => {
    expect(focusFrameInsets(3, true, 4)).toEqual({ borderWidth: 3, padding: 4 });
    expect(focusFrameInsets(3, false, 4)).toEqual({ borderWidth: 1, padding: 6 });
    expect(focusFrameInsets(1, true, 4)).toEqual({ borderWidth: 1, padding: 4 });
  });
});
