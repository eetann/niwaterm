import { expect, test } from "nsh/test";
import { createIpcRelay } from "./ipc-relay";

test("CLIの要求をipc.requestで送り、サーバーの答えをそのまま返す", async () => {
  const calls: Array<{ method: string; params: unknown }> = [];
  const relay = createIpcRelay(async (method, params) => {
    calls.push({ method, params });
    return { status: 200, headers: { "content-type": "application/json" }, body: "{}" };
  });
  const res = await relay({
    method: "POST",
    path: "/tab/new",
    query: { tile: "t1", missing: undefined },
    headers: { "x-niwaterm-tab-id": "tab-1" },
    body: "{}",
  });
  expect(calls).toEqual([
    {
      method: "ipc.request",
      params: {
        method: "POST",
        path: "/tab/new",
        query: { tile: "t1" },
        headers: { "x-niwaterm-tab-id": "tab-1" },
        body: "{}",
      },
    },
  ]);
  expect(res).toEqual({ status: 200, headers: { "content-type": "application/json" }, body: "{}" });
});

test("バイト列の本文はbase64から戻す", async () => {
  const relay = createIpcRelay(async () => ({ status: 200, headers: {}, bodyBase64: "AQID" }));
  const res = await relay({ method: "GET", path: "/x", query: {}, headers: {}, body: "" });
  expect(res.body).toEqual(new Uint8Array([1, 2, 3]));
});
