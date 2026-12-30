// 前回の状態（workspaces.json）の保存と復元。読めないファイルを、まっさらな状態で
// 上書きして復旧できなくしないこと

import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchApp, type TestApp, waitForPersisted } from "../harness/app";
import { pickId } from "../harness/niwa";

const BROKEN = '{"workspaces": [ broken';

let app: TestApp;

beforeAll(async () => {
  app = await launchApp();
});

afterAll(async () => {
  await app?.stop();
});

const statePath = () => join(app.stateDir, "workspaces.json");
const backupPath = () => join(app.stateDir, "workspaces.json.bak");

async function boardNames(): Promise<(string | null)[]> {
  const tree = await app.niwa.list();
  return tree.workspaces.flatMap((w) => w.boards).map((b) => b.name);
}

test("本体が壊れていても、1世代前の控えから復元する", async () => {
  const boardId = pickId(await app.niwa.ok(["board", "new", "--name", "kept-board"]), "board");
  await waitForPersisted(app, (text) => text.includes("kept-board"));
  // もう1回保存させ、控えにもkept-boardが入った状態にする
  await app.niwa.ok([
    "tab",
    "new",
    "--tile",
    (await app.niwa.list()).workspaces[0]!.boards.find((b) => b.id === boardId)!.tiles[0]!.id,
  ]);
  await waitForPersisted(app, () => readFileSync(backupPath(), "utf8").includes("kept-board"));
  await app.kill();
  writeFileSync(statePath(), BROKEN);
  await app.restart();
  expect(await boardNames()).toContain("kept-board");
});

test("本体も控えも読めないときは、新しい状態で上書きしない", async () => {
  await app.kill();
  writeFileSync(statePath(), BROKEN);
  writeFileSync(backupPath(), BROKEN);
  await app.restart();
  expect(await boardNames()).not.toContain("kept-board");
  // 変更を加えて保存が走る機会を作っても、壊れたファイルはそのまま残る
  await app.niwa.ok(["board", "new", "--name", "after-unreadable"]);
  // oxlint-disable-next-line landmines/no-fixed-sleep -- 別プロセスのアプリが保存しないことを確かめるので、待つ合図が無い
  await Bun.sleep(2000);
  expect(readFileSync(statePath(), "utf8")).toBe(BROKEN);
  expect(readFileSync(backupPath(), "utf8")).toBe(BROKEN);
});
