import { expect, test } from "nsh/test";
import { ServerRejectedError } from "../../../packages/protocol/src/client";
import {
  connectOrLaunchServer,
  isServerOutdated,
  OutdatedServerError,
  type ServerLaunchHost,
} from "./server-launch";

function fakeHost(options: {
  specified?: string;
  upAfter?: number;
  launchable?: boolean;
  /** 最初に繋いだときに投げるもの（古いサーバーが残っている場合） */
  outdated?: unknown;
}) {
  let now = 0;
  let launchedAt: number | null = null;
  let outdated = options.outdated;
  const launched: string[] = [];
  const connects: string[] = [];
  const stopped: string[] = [];
  const host: ServerLaunchHost<string> = {
    specifiedSocket: () => options.specified ?? null,
    defaultSocket: () => "/state/server.sock",
    launch(socket) {
      launched.push(socket);
      if (options.launchable !== false) launchedAt = now;
    },
    async connect(socket) {
      connects.push(socket);
      if (outdated !== undefined) throw outdated;
      if (options.upAfter === 0) return `connected ${socket}`;
      if (launchedAt !== null && now - launchedAt >= (options.upAfter ?? 0)) {
        return `connected ${socket}`;
      }
      throw new Error("ECONNREFUSED");
    },
    async stopOutdated(socket) {
      stopped.push(socket);
      outdated = undefined;
    },
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
    log: () => {},
  };
  return { host, launched, connects, stopped };
}

test("動いているサーバーがあれば起動せずに繋ぐ", async () => {
  const { host, launched } = fakeHost({ upAfter: 0 });
  expect(await connectOrLaunchServer(host)).toEqual({
    connection: "connected /state/server.sock",
    replaced: false,
  });
  expect(launched).toEqual([]);
});

test("いなければ起動し、待ち受けを始めるまで繋ぎ直す", async () => {
  const { host, launched, connects } = fakeHost({ upAfter: 300 });
  expect((await connectOrLaunchServer(host)).connection).toBe("connected /state/server.sock");
  expect(launched).toEqual(["/state/server.sock"]);
  expect(connects.length).toBeGreaterThan(2);
});

test("古いサーバーが残っていれば止めてから起動し直す", async () => {
  for (const outdated of [
    new OutdatedServerError("0.1.0+old"),
    new ServerRejectedError("vt", "libghostty-vt differs"),
  ]) {
    const { host, launched, stopped } = fakeHost({ upAfter: 0, outdated });
    expect(await connectOrLaunchServer(host)).toEqual({
      connection: "connected /state/server.sock",
      replaced: true,
    });
    expect(stopped).toEqual(["/state/server.sock"]);
    expect(launched).toEqual(["/state/server.sock"]);
  }
});

test("指定されたソケットのサーバーは、古くても止めない", async () => {
  const { host, stopped } = fakeHost({
    specified: "/tmp/other.sock",
    outdated: new OutdatedServerError("0.1.0+old"),
  });
  await expect(connectOrLaunchServer(host)).rejects.toThrow("differs");
  expect(stopped).toEqual([]);
});

test("指定されたソケットへ繋げなければ、起動せずに失敗する", async () => {
  const { host, launched } = fakeHost({ specified: "/tmp/other.sock" });
  await expect(connectOrLaunchServer(host)).rejects.toThrow("ECONNREFUSED");
  expect(launched).toEqual([]);
});

test("起動しても繋げないまま時間が過ぎたら失敗する", async () => {
  const { host } = fakeHost({ launchable: false });
  await expect(connectOrLaunchServer(host)).rejects.toThrow("起動したサーバーへ繋げません");
});

test("サーバーの実行ファイルの値が違えば古いとみなす", () => {
  expect(isServerOutdated("0.1.0+a-1.2", "a-1.2")).toBe(false);
  expect(isServerOutdated("0.1.0+a-1.2", "b-3.4")).toBe(true);
  // 実行ファイルの値を載せない前のサーバー
  expect(isServerOutdated("0.1.0", "a-1.2")).toBe(true);
  expect(isServerOutdated("0.1.0", null)).toBe(false);
});
