import { describe, expect, test } from "bun:test";
import { createArbiter } from "./arbiter";

function setup() {
  const applied: string[] = [];
  const arbiter = createArbiter<string>((call) => applied.push(call));
  return { arbiter, applied };
}

describe("createArbiter", () => {
  test("最初に大きさを伝えたクライアントがアクティブになり、ほかのクライアントの大きさは使わない", () => {
    const s = setup();
    s.arbiter.resize(1, "tab-1", "A 80x24");
    s.arbiter.resize(2, "tab-1", "B 120x40");
    s.arbiter.resize(1, "tab-1", "A 100x30");
    expect(s.arbiter.active()).toBe(1);
    expect(s.applied).toEqual(["A 80x24", "A 100x30"]);
  });

  test("操作したクライアントへ替わると、そのクライアントが伝えた大きさを流し直す", () => {
    const s = setup();
    s.arbiter.resize(1, "tab-1", "A 80x24");
    s.arbiter.resize(2, "tab-1", "B 120x40");
    s.arbiter.touch(2);
    s.arbiter.touch(2);
    expect(s.applied).toEqual(["A 80x24", "B 120x40"]);
    s.arbiter.resize(1, "tab-1", "A 90x24");
    expect(s.applied).toEqual(["A 80x24", "B 120x40"]);
  });

  test("アクティブなクライアントが大きさを伝えていないタブは、ほかのクライアントの大きさで動かす", () => {
    const s = setup();
    s.arbiter.resize(1, "tab-1", "A tab-1");
    s.arbiter.resize(2, "tab-2", "B tab-2");
    expect(s.applied).toEqual(["A tab-1", "B tab-2"]);
  });

  test("アクティブなクライアントが切れたら、残ったクライアントの大きさへ戻す", () => {
    const s = setup();
    s.arbiter.resize(1, "tab-1", "A");
    s.arbiter.resize(2, "tab-1", "B");
    s.arbiter.disconnected(1);
    expect(s.arbiter.active()).toBe(2);
    expect(s.applied).toEqual(["A", "B"]);
    s.arbiter.disconnected(2);
    expect(s.arbiter.active()).toBeNull();
  });
});
