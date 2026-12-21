import { describe, expect, test } from "bun:test";
import { localOnly } from "./local-only";

describe("localOnly", () => {
  const remotes = new Set([2]);
  const handler = localOnly(
    "server.shutdown",
    (params) => params,
    (conn) => remotes.has(conn),
  );

  test("ホストPCの中からの呼び出しは通す", () => {
    expect(handler("ok", { conn: 1 })).toBe("ok");
  });

  test("外から繋いできた接続の呼び出しは断る", () => {
    expect(() => handler("ok", { conn: 2 })).toThrow("only allowed from the host PC");
  });
});
