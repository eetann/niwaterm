import { describe, expect, test } from "bun:test";
import { encodeBase64, parseIpcRequest, toIpcCallResult } from "./ipc";

describe("parseIpcRequest", () => {
  test("省略できる項目を埋め、ヘッダの名前を小文字にする", () => {
    expect(
      parseIpcRequest({ method: "GET", path: "/ping", headers: { "X-Niwaterm-Tab-Id": "t1" } }),
    ).toEqual({
      method: "GET",
      path: "/ping",
      query: {},
      headers: { "x-niwaterm-tab-id": "t1" },
      body: "",
    });
  });

  test("形の合わないものは投げる", () => {
    expect(() => parseIpcRequest(null)).toThrow("params must be an object");
    expect(() => parseIpcRequest({ path: "/" })).toThrow("method must be a string");
    expect(() => parseIpcRequest({ method: "GET" })).toThrow("path must be a string");
    expect(() => parseIpcRequest({ method: "GET", path: "/", query: { a: 1 } })).toThrow(
      "query must be an object of strings",
    );
    expect(() => parseIpcRequest({ method: "GET", path: "/", body: 1 })).toThrow(
      "body must be a string",
    );
  });
});

describe("toIpcCallResult", () => {
  test("文字列の本文はそのまま、バイト列はbase64で返す", () => {
    expect(toIpcCallResult({ status: 200, headers: {}, body: "ok" })).toEqual({
      status: 200,
      headers: {},
      body: "ok",
    });
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253]);
    expect(toIpcCallResult({ status: 200, headers: {}, body: bytes })).toEqual({
      status: 200,
      headers: {},
      bodyBase64: Buffer.from(bytes).toString("base64"),
    });
  });

  test("base64は端数の詰め物も標準と同じ", () => {
    for (const length of [0, 1, 2, 3, 4, 5]) {
      const bytes = new Uint8Array(length).map((_, i) => (i * 97 + 13) & 255);
      expect(encodeBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
    }
  });
});
