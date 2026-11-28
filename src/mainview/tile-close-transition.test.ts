import { describe, expect, test } from "bun:test";
import type { TileLeaf, TileNode, TileSplit } from "../bun/tile-layout";
import { findCollapsedSplit, keepCollapsedSplit } from "./tile-close-transition";

function leaf(id: string): TileLeaf {
  return { kind: "leaf", id, tabIds: [`tab-${id}`], activeTabId: `tab-${id}` };
}

function split(id: string, first: TileNode, second: TileNode, ratio = 0.5): TileSplit {
  return { kind: "split", id, direction: "row", ratio, first, second };
}

describe("findCollapsedSplit", () => {
  test("ルートのsplitの片側を閉じたとき、畳まれたsplitと閉じた側を返す", () => {
    const prev = split("s", leaf("a"), leaf("b"));
    expect(findCollapsedSplit(prev, leaf("a"))).toEqual({ split: prev, closedSide: "second" });
    expect(findCollapsedSplit(prev, leaf("b"))).toEqual({ split: prev, closedSide: "first" });
  });

  test("入れ子のsplitの中で閉じたときも見つける", () => {
    const inner = split("s2", leaf("b"), leaf("c"));
    const prev = split("s1", leaf("a"), inner);
    const next = split("s1", leaf("a"), leaf("c"));
    expect(findCollapsedSplit(prev, next)).toEqual({ split: inner, closedSide: "first" });
  });

  test("残った側がsplitでも見つける", () => {
    const kept = split("s2", leaf("b"), leaf("c"));
    const prev = split("s1", leaf("a"), kept);
    expect(findCollapsedSplit(prev, kept)).toEqual({ split: prev, closedSide: "first" });
  });

  test("分割や変化なしではnull", () => {
    const one = split("s", leaf("a"), leaf("b"));
    expect(findCollapsedSplit(leaf("a"), one)).toBeNull();
    expect(findCollapsedSplit(one, one)).toBeNull();
  });

  test("閉じたはずのタイルが別の場所に残っているならnull", () => {
    const prev = split("s1", leaf("a"), split("s2", leaf("b"), leaf("c")));
    const next = split("s2", leaf("b"), split("s3", leaf("c"), leaf("a")));
    expect(findCollapsedSplit(prev, next)).toBeNull();
  });
});

describe("keepCollapsedSplit", () => {
  test("残った側を畳まれる前のsplitで包み直し、残った側の中身はnextのものを使う", () => {
    const inner = split("s2", leaf("b"), leaf("c"), 0.3);
    const prev = split("s1", leaf("a"), inner);
    const collapsed = findCollapsedSplit(prev, split("s1", leaf("a"), leaf("c")));
    if (!collapsed) throw new Error("collapsed split not found");
    const cWithNewTab: TileLeaf = { ...leaf("c"), tabIds: ["tab-c", "tab-new"] };
    expect(keepCollapsedSplit(split("s1", leaf("a"), cWithNewTab), collapsed)).toEqual(
      split("s1", leaf("a"), split("s2", leaf("b"), cWithNewTab, 0.3)),
    );
  });

  test("残った側がもう無ければnull", () => {
    const prev = split("s", leaf("a"), leaf("b"));
    const collapsed = findCollapsedSplit(prev, leaf("a"));
    if (!collapsed) throw new Error("collapsed split not found");
    expect(keepCollapsedSplit(leaf("x"), collapsed)).toBeNull();
  });
});
