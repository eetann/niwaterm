import { expect, test } from "nsh/test";
import type { TileNode } from "../../../packages/core/tile-layout";
import { ratioAtDivider, splitDividers, tileRects } from "./tile-rects";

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

test("分割の境目はgapの中央にあり、そこへ動かすと元の比率に戻る", () => {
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
  const dividers = splitDividers(tree, 410, 210, 10);
  expect(
    dividers.map((d) => [d.splitId, d.direction, d.position, d.crossStart, d.crossLength]),
  ).toEqual([
    ["s1", "row", 105, 0, 210],
    ["s2", "column", 105, 110, 300],
  ]);
  const [outer, inner] = dividers;
  if (!outer || !inner) throw new Error("境目がありません");
  expect(ratioAtDivider(outer, 105, 10)).toBe(0.25);
  expect(ratioAtDivider(outer, 205, 10)).toBe(0.5);
  expect(ratioAtDivider(inner, 105, 10)).toBe(0.5);
});
