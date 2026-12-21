import { expect, test } from "nsh/test";
import type { NiwaUiToastRequest } from "../../../packages/core/niwa-ui";
import { closeRemoteAccess, openRemoteAccess, type RemoteAccessOps } from "./remote-access";

function ops(confirmed: boolean, answer: (method: string) => unknown) {
  const calls: string[] = [];
  const toasts: NiwaUiToastRequest[] = [];
  const value: RemoteAccessOps = {
    confirm: async () => confirmed,
    call: async (method) => {
      calls.push(method);
      return answer(method);
    },
    toast: (request) => toasts.push(request),
  };
  return { value, calls, toasts };
}

const status = {
  open: true,
  port: 47321,
  defaultPort: 47321,
  listening: ["100.64.0.1:47321"],
  opening: false,
  lastError: null,
};

test("確かめてから開き、待ち受けたアドレスを知らせる", async () => {
  const o = ops(true, () => status);
  await openRemoteAccess(o.value);
  expect(o.calls).toEqual(["server.remote.open"]);
  expect(o.toasts[0]?.tone).toBe("success");
  expect(o.toasts[0]?.body).toContain("100.64.0.1:47321");
});

test("やめたら開かない", async () => {
  const o = ops(false, () => status);
  await openRemoteAccess(o.value);
  expect(o.calls).toEqual([]);
  expect(o.toasts).toEqual([]);
});

test("開けなければ理由を知らせる", async () => {
  const o = ops(true, () => {
    throw new Error("Tailscale is not connected");
  });
  await openRemoteAccess(o.value);
  expect(o.toasts[0]?.tone).toBe("destructive");
  expect(o.toasts[0]?.body).toBe("Tailscale is not connected");
});

test("閉じたら知らせる", async () => {
  const o = ops(true, () => ({ ...status, open: false, port: null, listening: [] }));
  await closeRemoteAccess(o.value);
  expect(o.calls).toEqual(["server.remote.close"]);
  expect(o.toasts[0]?.tone).toBe("info");
});
