import { createRecorder, describe, expect, test, useFakeTimers } from "./testing";
import { createDirExistenceCache } from "./dir-existence";

describe("createDirExistenceCache", () => {
  test("未チェックのパスは存在扱いで即答し、裏のチェックで消えていればonChangeで知らせる", async () => {
    const changes = createRecorder<void>();
    const cache = createDirExistenceCache({
      onChange: () => changes.push(),
      dirExists: async () => false,
      intervalMs: 10_000,
    });

    expect(cache.isMissing("/gone")).toBe(false);
    await changes.waitFor(1);

    expect(cache.isMissing("/gone")).toBe(true);
    expect(changes.items).toHaveLength(1);
    cache.dispose();
  });

  test("存在するパスはonChangeを呼ばない", async () => {
    const changes = createRecorder<void>();
    const cache = createDirExistenceCache({
      onChange: () => changes.push(),
      dirExists: async (path) => path === "/here",
      intervalMs: 10_000,
    });

    cache.isMissing("/here");
    // 後から確かめ始めたパスの知らせが届いた時点で、先のパスのチェックは済んでいる
    cache.isMissing("/gone");
    await changes.waitFor(1);

    expect(cache.isMissing("/here")).toBe(false);
    expect(changes.items).toHaveLength(1);
    cache.dispose();
  });

  test("同じパスを何度問い合わせてもstatは初回の1回だけ（描画のたびに叩かない）", async () => {
    let calls = 0;
    const cache = createDirExistenceCache({
      onChange: () => {},
      dirExists: async () => {
        calls++;
        return true;
      },
      intervalMs: 10_000,
    });

    // statは問い合わせの中で始まるので、待たずに数えられる
    for (let i = 0; i < 100; i++) cache.isMissing("/here");

    expect(calls).toBe(1);
    cache.dispose();
  });

  test("タイマーの周回で消えたディレクトリを拾い直す", async () => {
    const timers = useFakeTimers();
    try {
      let exists = true;
      const changes = createRecorder<void>();
      const cache = createDirExistenceCache({
        onChange: () => changes.push(),
        dirExists: async () => exists,
        intervalMs: 1000,
      });

      expect(cache.isMissing("/here")).toBe(false);
      exists = false;
      expect(cache.isMissing("/here")).toBe(false);
      timers.advance(1000);
      await changes.waitFor(1);

      expect(cache.isMissing("/here")).toBe(true);
      expect(changes.items).toHaveLength(1);
      cache.dispose();
    } finally {
      timers.restore();
    }
  });

  test("問い合わせが途絶えたパスはキャッシュから捨てる（閉じたBoardのパスを見張り続けない）", async () => {
    const timers = useFakeTimers();
    try {
      let calls = 0;
      let checked = Promise.resolve(true);
      const cache = createDirExistenceCache({
        onChange: () => {},
        dirExists: () => {
          calls++;
          checked = Promise.resolve(true);
          return checked;
        },
        intervalMs: 1000,
      });

      cache.isMissing("/here");
      for (let i = 0; i < 20; i++) {
        timers.advance(1000);
        // キャッシュの側が先に待ち始めているので、この周回のチェックが片付いてから次へ進む
        await checked;
      }
      // 最初の1回と、猶予の6周ぶん
      expect(calls).toBe(7);

      // 捨てられた後は問い合わせのたびに登録し直すので、statが再び走る
      cache.isMissing("/here");
      expect(calls).toBe(8);
      cache.dispose();
    } finally {
      timers.restore();
    }
  });
});
