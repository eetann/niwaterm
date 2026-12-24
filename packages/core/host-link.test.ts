import { createHostLink, type HostLinkState } from "./host-link";
import { describe, expect, test } from "./testing";

interface Conn {
  id: number;
  drop(reason: string): void;
  dropped: Promise<string>;
}

/** 手で進めるタイマーと、結果を手で決める接続 */
function harness() {
  let now = 0;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let nextTimer = 0;
  const attempts: { resolve(c: Conn): void; reject(e: Error): void }[] = [];
  const states: HostLinkState<Conn>[] = [];
  const released: number[] = [];
  let nextConn = 0;
  const link = createHostLink<Conn>({
    connect: () =>
      new Promise<Conn>((resolve, reject) => {
        attempts.push({ resolve, reject });
      }),
    dropped: (c) => c.dropped,
    release: (c) => released.push(c.id),
    onChange: (s) => states.push(s),
    setTimeout: (fn, ms) => {
      nextTimer += 1;
      timers.push({ at: now + ms, fn, id: nextTimer });
      return nextTimer;
    },
    clearTimeout: (id) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
    now: () => now,
    delays: [100, 500],
  });
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return {
    link,
    states,
    released,
    attempts,
    timers,
    async succeed(): Promise<Conn> {
      let drop: (reason: string) => void = () => {};
      nextConn += 1;
      const conn: Conn = {
        id: nextConn,
        drop: (r) => drop(r),
        dropped: new Promise<string>((r) => {
          drop = r;
        }),
      };
      attempts.at(-1)?.resolve(conn);
      await flush();
      return conn;
    },
    async fail(message: string) {
      attempts.at(-1)?.reject(new Error(message));
      await flush();
    },
    advance(ms: number) {
      now += ms;
      for (const t of timers.filter((t) => t.at <= now)) {
        timers.splice(timers.indexOf(t), 1);
        t.fn();
      }
    },
    flush,
  };
}

describe("createHostLink", () => {
  test("繋げなければ間を空けて繋ぎ直し、間は使い切ったら最後の値で繰り返す", async () => {
    const h = harness();
    expect(h.link.state()).toEqual({ kind: "connecting", attempt: 1, everConnected: false });
    await h.fail("refused");
    expect(h.link.state()).toMatchObject({ kind: "waiting", attempt: 1, error: "refused" });
    expect(h.timers[0]?.at).toBe(100);
    h.advance(100);
    expect(h.link.state()).toMatchObject({ kind: "connecting", attempt: 2 });
    await h.fail("refused");
    expect(h.timers[0]?.at).toBe(600);
    h.advance(500);
    await h.fail("refused");
    expect(h.timers[0]?.at).toBe(1100);
  });

  test("繋がっていたものが切れたら1回目の間から繋ぎ直す", async () => {
    const h = harness();
    await h.fail("refused");
    h.advance(100);
    const conn = await h.succeed();
    expect(h.link.state()).toEqual({ kind: "connected", connection: conn });
    conn.drop("サーバーとの接続が切れました");
    await h.flush();
    expect(h.released).toEqual([1]);
    expect(h.link.state()).toMatchObject({
      kind: "waiting",
      attempt: 1,
      everConnected: true,
      error: "サーバーとの接続が切れました",
    });
    h.advance(100);
    expect(h.link.state()).toMatchObject({ kind: "connecting", everConnected: true });
  });

  test("今すぐ繋ぎ直すと待たずに試す", async () => {
    const h = harness();
    await h.fail("refused");
    h.link.retryNow();
    expect(h.timers).toHaveLength(0);
    expect(h.link.state()).toMatchObject({ kind: "connecting", attempt: 2 });
  });

  test("閉じたら繋ぎ直さず、閉じた後に繋がったものは閉じる", async () => {
    const h = harness();
    h.link.close();
    expect(h.link.state()).toEqual({ kind: "closed" });
    await h.succeed();
    expect(h.released).toEqual([1]);
    expect(h.link.state()).toEqual({ kind: "closed" });
  });

  test("繋がっている間に閉じたら閉じて、切れても繋ぎ直さない", async () => {
    const h = harness();
    const conn = await h.succeed();
    h.link.close();
    expect(h.released).toEqual([1]);
    conn.drop("closed");
    await h.flush();
    expect(h.link.state()).toEqual({ kind: "closed" });
    expect(h.timers).toHaveLength(0);
  });
});
