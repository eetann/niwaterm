import { describe, expect, test } from "bun:test";
import type { ControlMessage } from "./control";
import { ConnectionClosedError, createRpc, type Handler, RemoteCallError } from "./rpc";

function setup(handlers: Record<string, Handler>) {
  const sent: Array<[number, ControlMessage]> = [];
  const logs: string[] = [];
  const first = Promise.withResolvers<void>();
  const rpc = createRpc({
    handlers,
    send: (conn, message) => {
      sent.push([conn, message]);
      first.resolve();
    },
    log: (message) => logs.push(message),
  });
  /** `answered`は最初のメッセージを送ったら決着する */
  return { rpc, sent, logs, answered: first.promise };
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
    const { rpc, sent, answered } = setup({ later: async () => undefined });
    rpc.message(1, call(2, "later"));
    await answered;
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

  test("notifyを渡せば、相手からの知らせを受け取る", () => {
    const notified: unknown[] = [];
    const rpc = createRpc({
      handlers: {},
      send() {},
      notify: (conn, method, params) => void notified.push([conn, method, params]),
      log() {},
    });
    rpc.message(0, JSON.stringify({ type: "notify", method: "model.changed", params: { a: 1 } }));
    expect(notified).toEqual([[0, "model.changed", { a: 1 }]]);
  });
});

describe("こちらからの呼び出し", () => {
  test("callを送り、同じ番号のresultで決着する", async () => {
    const { rpc, sent } = setup({});
    const answered = rpc.call(7, "gui.fontSize", { action: "increase" });
    expect(sent).toEqual([
      [7, { type: "call", id: 1, method: "gui.fontSize", params: { action: "increase" } }],
    ]);
    rpc.message(7, JSON.stringify({ type: "result", id: 1, result: 15 }));
    expect(await answered).toBe(15);
  });

  test("errorで答えたら失敗する", async () => {
    const { rpc } = setup({});
    const answered = rpc.call(7, "gui.notify", null);
    rpc.message(7, JSON.stringify({ type: "error", id: 1, error: { message: "denied" } }));
    await expect(answered).rejects.toBeInstanceOf(RemoteCallError);
  });

  test("別の接続からの同じ番号の答えは受け取らない", async () => {
    const { rpc, logs } = setup({});
    const answered = rpc.call(7, "gui.fontSize", null);
    rpc.message(8, JSON.stringify({ type: "result", id: 1, result: 99 }));
    expect(logs).toHaveLength(1);
    rpc.message(7, JSON.stringify({ type: "result", id: 1, result: 15 }));
    expect(await answered).toBe(15);
  });

  test("答える前に接続が切れたら、その接続への呼び出しだけ失敗する", async () => {
    const { rpc } = setup({});
    const lost = rpc.call(7, "gui.fontSize", null);
    const kept = rpc.call(8, "gui.fontSize", null);
    rpc.disconnected(7);
    await expect(lost).rejects.toBeInstanceOf(ConnectionClosedError);
    rpc.message(8, JSON.stringify({ type: "result", id: 2, result: 3 }));
    expect(await kept).toBe(3);
  });
});
