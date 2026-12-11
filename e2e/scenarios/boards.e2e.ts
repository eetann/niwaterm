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

async function boards() {
  const tree = await app.niwa.list();
  return tree.workspaces.find((w) => w.active)!.boards;
}

test("board newで名前付きのBoardが作られ、アクティブになる", async () => {
  const boardId = pickId(await app.niwa.ok(["board", "new", "--name", "e2e-board"]), "board");
  const list = await boards();
  expect(list).toHaveLength(2);
  const created = list.find((b) => b.id === boardId)!;
  expect(created.name).toBe("e2e-board");
  expect(created.active).toBe(true);
  await app.niwa.echoAndWait(created.tabs[0]!.id, "board-new-marker");
});

test("board switchで元のBoardへ戻り、背面のBoardのタブにも打ち込める", async () => {
  const [first, second] = await boards();
  const target = first!.active ? second! : first!;
  const other = first!.active ? first! : second!;
  await app.niwa.ok(["board", "switch", "--board", target.id]);
  expect((await boards()).find((b) => b.active)?.id).toBe(target.id);
  await app.niwa.echoAndWait(other.tabs[0]!.id, "inactive-board-marker");
});

test("board closeでBoardが消える", async () => {
  const inactive = (await boards()).find((b) => !b.active)!;
  await app.niwa.ok(["board", "close", "--board", inactive.id]);
  const list = await boards();
  expect(list.map((b) => b.id)).not.toContain(inactive.id);
});
