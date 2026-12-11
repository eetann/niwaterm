// CLIとアプリの間のIPCが、長く待つリクエストを途中で切らず、相手がいないときは
// いつまでも待たずに失敗すること

import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchApp, type TestApp } from "../harness/app";
import { sleepThenEchoCommand } from "../harness/shell";

let app: TestApp;

beforeAll(async () => {
  app = await launchApp();
});

afterAll(async () => {
  await app?.stop();
});

test("10秒以上かかるpopup open --capture-stdoutも切られずに結果を返す", async () => {
  // 待ち時間はCLI側・サーバー側の既定のタイムアウト（10秒）を超えるようにする
  const out = await app.niwa.ok([
    "popup",
    "open",
    "--capture-stdout",
    "--",
    sleepThenEchoCommand(12, "long-wait-marker"),
  ]);
  expect(out).toContain("long-wait-marker");
}, 60_000);

test("アプリが落ちた後のCLIは、ハングせずに失敗する", async () => {
  await app.kill();
  const startedAt = Date.now();
  const result = await app.niwa.run(["list"]);
  expect(result.code).not.toBe(0);
  expect(Date.now() - startedAt).toBeLessThan(30_000);
}, 60_000);
