import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchApp, type TestApp } from "../harness/app";
import { pickId } from "../harness/niwa";

let app: TestApp;

beforeAll(async () => {
  app = await launchApp();
});

afterAll(async () => {
  await app?.stop();
});

async function activeBoard() {
  const tree = await app.niwa.list();
  return tree.workspaces.find((w) => w.active)!.boards.find((b) => b.active)!;
}

test("tile splitでタイルが2つになり、新しいタイルのシェルが動く", async () => {
  const original = (await activeBoard()).tiles[0]!.id;
  const out = await app.niwa.ok([
    "tile",
    "split",
    "--tile",
    original,
    "--orientation",
    "horizontal",
  ]);
  const tileId = pickId(out, "tile");
  const tabId = pickId(out, "tab");

  const board = await activeBoard();
  expect(board.tiles.map((t) => t.id).sort()).toEqual([original, tileId].sort());
  await app.niwa.echoAndWait(tabId, "split-marker");
});

test("tile focusでフォーカスが移る", async () => {
  const board = await activeBoard();
  const unfocused = board.tiles.find((t) => !t.focused)!;
  await app.niwa.ok(["tile", "focus", "--tile", unfocused.id]);
  const after = await activeBoard();
  expect(after.tiles.find((t) => t.focused)?.id).toBe(unfocused.id);
});

test("タイルの最後のタブを閉じるとタイルも消える", async () => {
  const board = await activeBoard();
  const [keep, drop] = board.tiles;
  await app.niwa.ok(["tab", "close", "--tab", drop!.activeTabId]);
  const after = await activeBoard();
  expect(after.tiles.map((t) => t.id)).toEqual([keep!.id]);
});
