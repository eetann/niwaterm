import { expect, test } from "nsh/test";
import type { TileLeaf } from "../../../packages/core/tile-layout";
import { tabDropTarget } from "./tab-drop";
import type { TileRect } from "./tile-rects";

const leaf = (id: string): TileLeaf => ({
  kind: "leaf",
  id,
  tabIds: [`${id}-tab`],
  activeTabId: `${id}-tab`,
});

const rects: TileRect[] = [
  { leaf: leaf("a"), x: 0, y: 0, width: 400, height: 400 },
  { leaf: leaf("b"), x: 410, y: 0, width: 400, height: 400 },
];

test("タイルの中央に落とすとそのタイルへ移し、全体を塗る", () => {
  expect(tabDropTarget(rects, { x: 610, y: 200 }, () => 24)).toEqual({
    tileId: "b",
    zone: "center",
    highlight: { x: 410, y: 0, width: 400, height: 400 },
  });
});

test("端の帯に落とすとその向きに分割し、半分を塗る", () => {
  expect(tabDropTarget(rects, { x: 790, y: 200 }, () => 24)).toMatchObject({
    tileId: "b",
    zone: "right",
    highlight: { x: 610, y: 0, width: 200, height: 400 },
  });
  expect(tabDropTarget(rects, { x: 200, y: 390 }, () => 24)).toMatchObject({
    tileId: "a",
    zone: "bottom",
    highlight: { x: 0, y: 200, width: 400, height: 200 },
  });
});

test("タブバーの上は上端の帯でも中央として扱う", () => {
  expect(tabDropTarget(rects, { x: 200, y: 10 }, () => 24)?.zone).toBe("center");
  // タブバーを重ね置きにしたタイルは上端の帯になる
  expect(tabDropTarget(rects, { x: 200, y: 10 }, () => 0)?.zone).toBe("top");
});

test("タイルの間やタイル領域の外ではどこにも落とさない", () => {
  expect(tabDropTarget(rects, { x: 405, y: 200 }, () => 24)).toBeNull();
  expect(tabDropTarget(rects, { x: -5, y: 200 }, () => 24)).toBeNull();
});
