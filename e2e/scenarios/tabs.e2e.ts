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
  const workspace = tree.workspaces.find((w) => w.active)!;
  return workspace.boards.find((b) => b.active)!;
}

test("tab newで同じタイルにタブが増え、新しいタブがアクティブになる", async () => {
  const before = await activeBoard();
  const tileId = before.tiles[0]!.id;
  const tabId = pickId(await app.niwa.ok(["tab", "new", "--tile", tileId]), "tab");

  const after = await activeBoard();
  const tile = after.tiles.find((t) => t.id === tileId)!;
  expect(tile.tabIds).toHaveLength(2);
  expect(tile.activeTabId).toBe(tabId);
  await app.niwa.echoAndWait(tabId, "tab-new-marker");
});

test("tab switchでアクティブなタブが切り替わる", async () => {
  const tile = (await activeBoard()).tiles[0]!;
  const [first, second] = tile.tabIds;
  await app.niwa.ok(["tab", "switch", "--tab", first!]);
  expect((await activeBoard()).tiles[0]!.activeTabId).toBe(first!);
  await app.niwa.ok(["tab", "switch", "--tile", tile.id, "--direction", "next"]);
  expect((await activeBoard()).tiles[0]!.activeTabId).toBe(second!);
});

test("背面に回ったタブにもsend-keysとcaptureが効く", async () => {
  const tile = (await activeBoard()).tiles[0]!;
  const background = tile.tabIds.find((id) => id !== tile.activeTabId)!;
  await app.niwa.echoAndWait(background, "background-tab-marker");
});

test("tab closeでタブが消える", async () => {
  const tile = (await activeBoard()).tiles[0]!;
  const target = tile.tabIds[1]!;
  await app.niwa.ok(["tab", "close", "--tab", target]);
  const after = (await activeBoard()).tiles[0]!;
  expect(after.tabIds).toEqual([tile.tabIds[0]!]);
});
