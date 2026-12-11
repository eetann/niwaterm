import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchApp, type TestApp } from "../harness/app";

let app: TestApp;

beforeAll(async () => {
  app = await launchApp();
});

afterAll(async () => {
  await app?.stop();
});

test("起動直後は1ワークスペース・1タブで、pingに応答する", async () => {
  expect(await app.niwa.ok(["ping"])).toMatch(/^pong/);
  const tree = await app.niwa.list();
  expect(tree.workspaces).toHaveLength(1);
  expect(tree.workspaces[0]?.boards[0]?.tabs).toHaveLength(1);
});

test("send-keysで打ったコマンドの出力がcaptureに出る", async () => {
  const tabId = (await app.niwa.list()).workspaces[0]!.boards[0]!.tabs[0]!.id;
  await app.niwa.echoAndWait(tabId, "smoke-marker-1");
});
