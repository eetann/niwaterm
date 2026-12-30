// 知らせ（コールバック）を積み、届くのを待てる記録。テストが決め打ちの時間を待たず、確かめたい知らせ
// そのものを待つために使う。nsh testのテスト（apps/desktop/）からも使うので、テストランナーに依存しない。
//
// 「知らせが来ないこと」は、確かめたい操作の後に必ず知らせが来る操作を続け、後のものが届いた時点で
// 記録に余計なものが無いことを見る。

export interface Recorder<T> {
  /** 届いた順の記録 */
  readonly items: readonly T[];
  push(item: T): void;
  /** 合わせて`count`件が届くまで待つ。既に届いていればすぐに返る */
  waitFor(count: number): Promise<void>;
  /** 記録が`done`を満たすまで待つ。確かめるのは届いた時だけ */
  until(done: (items: readonly T[]) => boolean): Promise<void>;
}

export function createRecorder<T>(): Recorder<T> {
  const items: T[] = [];
  let waiting: Array<{ done(items: readonly T[]): boolean; resolve(): void }> = [];

  function until(done: (items: readonly T[]) => boolean): Promise<void> {
    if (done(items)) return Promise.resolve();
    return new Promise((resolve) => waiting.push({ done, resolve }));
  }

  return {
    items,
    push(item) {
      items.push(item);
      const ready = waiting.filter((w) => w.done(items));
      waiting = waiting.filter((w) => !ready.includes(w));
      for (const w of ready) w.resolve();
    },
    waitFor: (count) => until((all) => all.length >= count),
    until,
  };
}
