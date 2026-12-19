import { describe, expect, test } from "bun:test";
import vectors from "../test-vectors.json";
import {
  type ClientStreamMessage,
  decodeClientStream,
  decodeServerStream,
  encodeClientStream,
  encodeServerStream,
  type ServerStreamMessage,
} from "./terminal";

function fromHex(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (b) => Number.parseInt(b, 16));
}

/** test-vectors.jsonの`data`（16進）をバイト列にする */
function message<T>(raw: Record<string, unknown>): T {
  const data = raw["data"];
  return (typeof data === "string" ? { ...raw, data: fromHex(data) } : raw) as T;
}

describe("サーバーからのストリーム", () => {
  for (const v of vectors.terminal.server) {
    test(`Rust側と同じバイト列になる: ${v.name}`, () => {
      const m = message<ServerStreamMessage>(v.message);
      expect(encodeServerStream(m)).toEqual(fromHex(v.payload));
      expect(decodeServerStream(fromHex(v.payload))).toEqual(m);
    });
  }

  test("知らない種類・短すぎるペイロードは投げる", () => {
    expect(() => decodeServerStream(Uint8Array.of(99))).toThrow(RangeError);
    expect(() => decodeServerStream(Uint8Array.of(3, 0, 0))).toThrow(RangeError);
    expect(() => decodeServerStream(new Uint8Array())).toThrow(RangeError);
  });

  test("numberで表せない通し番号は投げる", () => {
    const payload = new Uint8Array(9);
    payload[0] = 3;
    payload.fill(0xff, 1);
    expect(() => decodeServerStream(payload)).toThrow(RangeError);
  });
});

describe("クライアントからのストリーム", () => {
  for (const v of vectors.terminal.client) {
    test(`Rust側と同じバイト列になる: ${v.name}`, () => {
      const m = message<ClientStreamMessage>(v.message);
      expect(encodeClientStream(m)).toEqual(fromHex(v.payload));
      expect(decodeClientStream(fromHex(v.payload))).toEqual(m);
    });
  }

  test("知らない種類は投げる", () => {
    expect(() => decodeClientStream(Uint8Array.of(9))).toThrow(RangeError);
  });
});
