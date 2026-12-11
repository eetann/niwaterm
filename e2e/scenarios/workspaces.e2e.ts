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

test("workspace newで新しいワークスペースが作られ、アクティブになる", async () => {
  const workspaceId = pickId(await app.niwa.ok(["workspace", "new"]), "workspace");
  const tree = await app.niwa.list();
  expect(tree.workspaces).toHaveLength(2);
  const created = tree.workspaces.find((w) => w.id === workspaceId)!;
  expect(created.active).toBe(true);
  const tabId = created.boards[0]!.tabs[0]!.id;
  await app.niwa.echoAndWait(tabId, "workspace-new-marker");
});

test("workspace switchで元のワークスペースへ戻る", async () => {
  const first = (await app.niwa.list()).workspaces.find((w) => !w.active)!;
  await app.niwa.ok(["workspace", "switch", "--workspace", first.id]);
  const tree = await app.niwa.list();
  expect(tree.workspaces.find((w) => w.active)?.id).toBe(first.id);
});

test("workspace closeでワークスペースが消える", async () => {
  const other = (await app.niwa.list()).workspaces.find((w) => !w.active)!;
  await app.niwa.ok(["workspace", "close", "--workspace", other.id]);
  const tree = await app.niwa.list();
  expect(tree.workspaces.map((w) => w.id)).not.toContain(other.id);
  expect(tree.workspaces).toHaveLength(1);
});
