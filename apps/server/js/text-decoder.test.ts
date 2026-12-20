import { describe, expect, test } from "bun:test";
import { ServerTextDecoder } from "./text-decoder";

describe("ServerTextDecoder", () => {
  test("UTF-8・UTF-16LEを標準のTextDecoderと同じに読む", () => {
    const text = "hi 日本語 🌱\n";
    const utf8 = new TextEncoder().encode(text);
    expect(new ServerTextDecoder().decode(utf8)).toBe(text);
    const utf16 = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i++) {
      utf16[i * 2] = text.charCodeAt(i) & 0xff;
      utf16[i * 2 + 1] = text.charCodeAt(i) >> 8;
    }
    expect(new ServerTextDecoder("utf-16le").decode(utf16)).toBe(text);
  });

  test("読めないバイトはU+FFFDにする", () => {
    const bytes = new Uint8Array([0x61, 0xff, 0xe3, 0x81, 0x62]);
    expect(new ServerTextDecoder().decode(bytes)).toBe(new TextDecoder().decode(bytes));
  });

  test("知らない文字コードは断る", () => {
    expect(() => new ServerTextDecoder("shift_jis")).toThrow("unsupported");
  });
});
