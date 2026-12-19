import { describe, expect, test } from "bun:test";
import type { ControlMessage } from "../../../packages/protocol/src/control";
import { createRpc, type Handler } from "./rpc";

function setup(handlers: Record<string, Handler>) {
  const sent: Array<[number, ControlMessage]> = [];
  const logs: string[] = [];
  const rpc = createRpc({
    handlers,
    send: (conn, message) => sent.push([conn, message]),
    log: (message) => logs.push(message),
  });
  return { rpc, sent, logs };
}

const call = (id: number, method: string, params?: unknown) =>
  JSON.stringify({ type: "call", id, method, params });

describe("createRpc", () => {
  test("ハンドラーの戻り値をresultで返す", async () => {
    const { rpc, sent } = setup({ echo: (params, { conn }) => ({ params, conn }) });
    rpc.message(4, call(1, "echo", { a: 1 }));
    await Promise.resolve();
    expect(sent).toEqual([[4, { type: "result", id: 1, result: { params: { a: 1 }, conn: 4 } }]]);
  });

  test("Promiseを待ってから返し、undefinedはnullにする", async () => {
    const { rpc, sent } = setup({ later: async () => undefined });
    rpc.message(1, call(2, "later"));
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([[1, { type: "result", id: 2, result: null }]]);
  });

  test("投げた例外はerrorで返す", async () => {
    const { rpc, sent } = setup({
      fail: () => {
        throw new Error("nope");
      },
    });
    rpc.message(1, call(3, "fail"));
    await Promise.resolve();
    expect(sent).toEqual([[1, { type: "error", id: 3, error: { message: "nope" } }]]);
  });

  test("知らないメソッドはerrorで返す（Objectの組み込みの名前も含む）", () => {
    const { rpc, sent } = setup({});
    rpc.message(1, call(4, "nothing"));
    rpc.message(1, call(5, "toString"));
    expect(sent.map(([, m]) => m)).toEqual([
      { type: "error", id: 4, error: { message: "unknown method: nothing" } },
      { type: "error", id: 5, error: { message: "unknown method: toString" } },
    ]);
  });

  test("callでない・読めないメッセージは答えずにログへ出す", () => {
    const { rpc, sent, logs } = setup({});
    rpc.message(1, "{");
    rpc.message(1, JSON.stringify({ type: "notify", method: "x" }));
    expect(sent).toEqual([]);
    expect(logs).toHaveLength(2);
  });
});
