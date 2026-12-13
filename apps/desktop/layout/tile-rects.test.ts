import { expect, test } from "nsh/test";
import type { TileNode } from "../../../src/core/tile-layout";
import { tileRects } from "./tile-rects";

const leaf = (id: string): TileNode => ({
  kind: "leaf",
  id,
  tabIds: [`${id}-tab`],
  activeTabId: `${id}-tab`,
});

test("分割は間にgapを空けて、残りをratioで分ける", () => {
  const tree: TileNode = {
    kind: "split",
    id: "s1",
    direction: "row",
    ratio: 0.25,
    first: leaf("a"),
    second: {
      kind: "split",
      id: "s2",
      direction: "column",
      ratio: 0.5,
      first: leaf("b"),
      second: leaf("c"),
    },
  };
  const rects = tileRects(tree, 410, 210, 10).map((r) => [r.leaf.id, r.x, r.y, r.width, r.height]);
  expect(rects).toEqual([
    ["a", 0, 0, 100, 210],
    ["b", 110, 0, 300, 100],
    ["c", 110, 110, 300, 100],
  ]);
});

test("タイル1つなら全体を使う", () => {
  expect(tileRects(leaf("a"), 300, 200, 8).map((r) => [r.x, r.y, r.width, r.height])).toEqual([
    [0, 0, 300, 200],
  ]);
});
