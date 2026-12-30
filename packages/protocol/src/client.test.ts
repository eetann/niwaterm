import { describe, expect, test } from "bun:test";
import { connectClient, type ControlPipe, ServerRejectedError } from "./client";
import { PROTOCOL_VERSION } from "./control";
import { ConnectionClosedError } from "./rpc";

/** サーバー側の端。`toClient`で送り、`sent`にクライアントが送ったものが溜まる（`answered`は最初のresultで決着する） */
function pipe() {
  const sent: unknown[] = [];
  const queue: Array<string | null> = [];
  const waiting: Array<(text: string | null) => void> = [];
  const answer = Promise.withResolvers<void>();
  let closed = false;
  const toClient = (message: unknown) => {
    const text = message === null ? null : JSON.stringify(message);
    const wake = waiting.shift();
    if (wake) wake(text);
    else queue.push(text);
  };
  const end: ControlPipe = {
    next: () =>
      queue.length > 0
        ? Promise.resolve(queue.shift()!)
        : new Promise((resolve) => waiting.push(resolve)),
    send(text) {
      const message = JSON.parse(text) as { type: string };
      sent.push(message);
      if (message.type === "result") answer.resolve();
    },
    close() {
      closed = true;
      toClient(null);
    },
  };
  return { end, sent, toClient, answered: answer.promise, isClosed: () => closed };
}

const welcome = { type: "welcome", protocol: PROTOCOL_VERSION, vt: "1.3.0", server: "0.1.0" };

describe("connectClient", () => {
  test("helloで名乗り、welcomeを受けたら呼び出し・知らせ・サーバーからの呼び出しが流れる", async () => {
    const server = pipe();
    const notified: unknown[] = [];
    server.toClient(welcome);
    const client = await connectClient(server.end, {
      client: "gui",
      vt: "1.3.0",
      handlers: { "gui.windowFocused": () => true },
      notify: (method, params) => void notified.push([method, params]),
      log() {},
    });
    expect(server.sent[0]).toEqual({
      type: "hello",
      protocol: PROTOCOL_VERSION,
      vt: "1.3.0",
      client: "gui",
    });
    expect(client.welcome.server).toBe("0.1.0");

    const pong = client.call("ping");
    expect(server.sent[1]).toEqual({ type: "call", id: 1, method: "ping", params: null });
    server.toClient({ type: "result", id: 1, result: { pong: true } });
    expect(await pong).toEqual({ pong: true });

    server.toClient({ type: "notify", method: "model.changed", params: { a: 1 } });
    server.toClient({ type: "call", id: 9, method: "gui.windowFocused", params: null });
    // 知らせは呼び出しより先に送ったので、答えが返った時点で届いている
    await server.answered;
    expect(notified).toEqual([["model.changed", { a: 1 }]]);
    expect(server.sent[2]).toEqual({ type: "result", id: 9, result: true });
  });

  test("認証を渡したときだけhelloに載せる", async () => {
    const server = pipe();
    server.toClient(welcome);
    await connectClient(server.end, {
      client: "niwa",
      vt: null,
      auth: { type: "token", token: "abc" },
      log() {},
    });
    expect(server.sent[0]).toMatchObject({ auth: { type: "token", token: "abc" } });
  });

  test("切れたら、答えを待っている呼び出しを失敗させてclosedが決着する", async () => {
    const server = pipe();
    server.toClient(welcome);
    const client = await connectClient(server.end, { client: "gui", vt: null, log() {} });
    const waiting = client.call("model.snapshot");
    server.toClient(null);
    await client.closed;
    expect(waiting).rejects.toBeInstanceOf(ConnectionClosedError);
  });

  test("rejectなら理由を付けて失敗し、接続を閉じる", async () => {
    const server = pipe();
    server.toClient({
      type: "reject",
      reason: "vt",
      message: "libghostty-vt differs",
      protocol: PROTOCOL_VERSION,
      vt: "1.3.0",
      server: "0.1.0",
    });
    const connecting = connectClient(server.end, { client: "gui", vt: "1.2.0", log() {} });
    expect(connecting).rejects.toBeInstanceOf(ServerRejectedError);
    await connecting.catch(() => {});
    expect(server.isClosed()).toBe(true);
  });

  test("welcomeの前に切れたら失敗する", async () => {
    const server = pipe();
    server.toClient(null);
    expect(connectClient(server.end, { client: "gui", vt: null, log() {} })).rejects.toThrow(
      "the server closed the connection",
    );
  });
});
