import { expect, test } from "nsh/test";
import { connectOrLaunchServer, type ServerLaunchHost } from "./server-launch";

function fakeHost(options: { specified?: string; upAfter?: number; launchable?: boolean }) {
  let now = 0;
  let launchedAt: number | null = null;
  const launched: string[] = [];
  const connects: string[] = [];
  const host: ServerLaunchHost<string> = {
    specifiedSocket: () => options.specified ?? null,
    defaultSocket: () => "/state/server.sock",
    launch(socket) {
      launched.push(socket);
      if (options.launchable !== false) launchedAt = now;
    },
    async connect(socket) {
      connects.push(socket);
      if (options.upAfter === 0) return `connected ${socket}`;
      if (launchedAt !== null && now - launchedAt >= (options.upAfter ?? 0)) {
        return `connected ${socket}`;
      }
      throw new Error("ECONNREFUSED");
    },
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
    log: () => {},
  };
  return { host, launched, connects };
}

test("動いているサーバーがあれば起動せずに繋ぐ", async () => {
  const { host, launched } = fakeHost({ upAfter: 0 });
  expect(await connectOrLaunchServer(host)).toBe("connected /state/server.sock");
  expect(launched).toEqual([]);
});

test("いなければ起動し、待ち受けを始めるまで繋ぎ直す", async () => {
  const { host, launched, connects } = fakeHost({ upAfter: 300 });
  expect(await connectOrLaunchServer(host)).toBe("connected /state/server.sock");
  expect(launched).toEqual(["/state/server.sock"]);
  expect(connects.length).toBeGreaterThan(2);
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
