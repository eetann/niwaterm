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

test("popup openで開いたシェルに打ち込め、popup closeで閉じる", async () => {
  const tabId = pickId(await app.niwa.ok(["popup", "open"]), "tab");
  await app.niwa.echoAndWait(tabId, "popup-shell-marker");
  await app.niwa.ok(["popup", "close"]);
  // 閉じたポップアップのタブは画面を取れなくなる
  const result = await app.niwa.run(["tab", "capture", "--tab", tabId]);
  expect(result.code).not.toBe(0);
});

test("popup open --capture-stdoutはコマンドの標準出力をそのまま返す", async () => {
  const out = await app.niwa.ok([
    "popup",
    "open",
    "--capture-stdout",
    "--",
    "echo",
    "popup-stdout-marker",
  ]);
  expect(out).toContain("popup-stdout-marker");
});

test("popup toggleで隠しても中のシェルは動き続け、もう一度で出る", async () => {
  const tabId = pickId(await app.niwa.ok(["popup", "open"]), "tab");
  expect((await app.niwa.ok(["popup", "toggle"])).trim()).toBe("popup: hidden");
  await app.niwa.echoAndWait(tabId, "hidden-popup-marker");
  expect((await app.niwa.ok(["popup", "toggle"])).trim()).toBe("popup: visible");
  await app.niwa.ok(["popup", "close"]);
});

test("popup promoteで、ポップアップのシェルをそのままフォーカス中タイルのタブにする", async () => {
  const tabId = pickId(await app.niwa.ok(["popup", "open"]), "tab");
  await app.niwa.echoAndWait(tabId, "before-promote-marker");
  const out = await app.niwa.ok(["popup", "promote"]);
  const promoted = pickId(out, "tab");
  const tree = await app.niwa.list();
  const board = tree.workspaces.find((w) => w.active)!.boards.find((b) => b.active)!;
  const tile = board.tiles.find((t) => t.id === pickId(out, "tile"))!;
  expect(tile.tabIds).toContain(promoted);
  // PTYは引き継がれるので、ポップアップで出した内容がそのまま残っている
  await app.niwa.waitForCapture(promoted, "before-promote-marker");
  await app.niwa.echoAndWait(promoted, "after-promote-marker");
  // ポップアップはもう開いていないので、もう一度開ける
  const reopened = pickId(await app.niwa.ok(["popup", "open"]), "tab");
  await app.niwa.echoAndWait(reopened, "reopened-popup-marker");
  await app.niwa.ok(["popup", "close"]);
});
