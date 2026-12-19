import { describe, expect, test } from "bun:test";
import { decodeBase64, encodeBase64, ipcCallBody } from "./ipc";

describe("base64", () => {
  test("端数の詰め物も標準と同じに符号化し、元へ戻せる", () => {
    for (const length of [0, 1, 2, 3, 4, 5, 256]) {
      const bytes = new Uint8Array(length).map((_, i) => (i * 97 + 13) & 255);
      const text = encodeBase64(bytes);
      expect(text).toBe(Buffer.from(bytes).toString("base64"));
      expect(decodeBase64(text)).toEqual(bytes);
    }
  });

  test("base64でない文字は読まない", () => {
    expect(() => decodeBase64("ab!d")).toThrow();
  });
});

describe("ipcCallBody", () => {
  test("文字列の本文はそのまま、bodyBase64はバイト列へ戻す", () => {
    expect(ipcCallBody({ status: 200, headers: {}, body: "ok" })).toBe("ok");
    expect(ipcCallBody({ status: 200, headers: {}, bodyBase64: "AQID" })).toEqual(
      new Uint8Array([1, 2, 3]),
    );
  });
});
