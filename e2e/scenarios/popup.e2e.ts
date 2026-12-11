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
