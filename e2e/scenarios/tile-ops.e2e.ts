// タイルの大きさ・ズーム・方向でのフォーカス移動と、フォーカス中だけズームするタブ

import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchApp, type TestApp } from "../harness/app";
import { type LayoutNode, pickId } from "../harness/niwa";

let app: TestApp;
let left: string;
let right: string;

beforeAll(async () => {
  app = await launchApp();
  const board = await activeBoard();
  left = board.tiles[0]!.id;
  // verticalは左右に並べる（layout.e2e.tsのプリセットと同じ向き）
  right = pickId(
    await app.niwa.ok(["tile", "split", "--tile", left, "--orientation", "vertical"]),
    "tile",
  );
});

afterAll(async () => {
  await app?.stop();
});

async function activeBoard() {
  const tree = await app.niwa.list();
  return tree.workspaces.find((w) => w.active)!.boards.find((b) => b.active)!;
}

async function rootRatio(): Promise<number> {
  const layout: LayoutNode = (await activeBoard()).layout;
  if (layout.kind !== "split") throw new Error("分割されていません");
  return layout.ratio;
}

test("tile resizeで分割の比率が動き、分割の無い向きは失敗する", async () => {
  const before = await rootRatio();
  await app.niwa.ok(["tile", "resize", "--tile", left, "--direction", "right", "--amount", "0.1"]);
  const grown = await rootRatio();
  expect(grown).toBeCloseTo(before + 0.1, 5);
  await app.niwa.ok(["tile", "resize", "--tile", left, "--direction", "left", "--amount", "0.1"]);
  expect(await rootRatio()).toBeCloseTo(before, 5);
  const result = await app.niwa.run(["tile", "resize", "--tile", left, "--direction", "up"]);
  expect(result.code).not.toBe(0);
});

test("tile focus --directionで隣のタイルへ移る", async () => {
  await app.niwa.ok(["tile", "focus", "--tile", left]);
  await app.niwa.ok(["tile", "focus", "--direction", "right"]);
  expect((await activeBoard()).tiles.find((t) => t.focused)?.id).toBe(right);
  await app.niwa.ok(["tile", "focus", "--direction", "left"]);
  expect((await activeBoard()).tiles.find((t) => t.focused)?.id).toBe(left);
});

test("tile zoomでズームし、もう一度で戻る", async () => {
  await app.niwa.ok(["tile", "zoom", "--tile", left]);
  expect((await activeBoard()).tiles.find((t) => t.id === left)?.zoomed).toBe(true);
  await app.niwa.ok(["tile", "zoom", "--tile", left]);
  expect((await activeBoard()).tiles.find((t) => t.zoomed)).toBeUndefined();
});

test("auto-zoomのタブはフォーカスしている間だけタイルをズームする", async () => {
  const tabId = pickId(await app.niwa.ok(["tab", "new", "--tile", right, "--auto-zoom"]), "tab");
  expect((await app.niwa.findTab(tabId))?.autoZoom).toBe(true);
  await app.niwa.ok(["tile", "focus", "--tile", right]);
  expect((await activeBoard()).tiles.find((t) => t.id === right)?.zoomed).toBe(true);
  await app.niwa.ok(["tile", "focus", "--tile", left]);
  expect((await activeBoard()).tiles.find((t) => t.zoomed)).toBeUndefined();

  await app.niwa.ok(["tab", "auto-zoom", "clear", "--tab", tabId]);
  expect((await app.niwa.findTab(tabId))?.autoZoom).toBe(false);
  await app.niwa.ok(["tile", "focus", "--tile", right]);
  expect((await activeBoard()).tiles.find((t) => t.zoomed)).toBeUndefined();

  await app.niwa.ok(["tab", "auto-zoom", "set", "--tab", tabId]);
  expect((await app.niwa.findTab(tabId))?.autoZoom).toBe(true);
});

test("tab focusで別のBoardのタブへ切り替わる", async () => {
  const board = await activeBoard();
  const target = board.tiles.find((t) => t.id === left)!.activeTabId;
  pickId(await app.niwa.ok(["board", "new"]), "board");
  expect((await activeBoard()).id).not.toBe(board.id);
  await app.niwa.ok(["tab", "focus", "--tab", target]);
  const after = await activeBoard();
  expect(after.id).toBe(board.id);
  expect(after.tiles.find((t) => t.focused)?.activeTabId).toBe(target);
});
