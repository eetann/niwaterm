// ワークスペース・Boardの名前の付け替えと並べ替え。名前で指定できること、並びが再起動後も残ること

import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchApp, type TestApp, waitForPersisted } from "../harness/app";
import { pickId } from "../harness/niwa";

let app: TestApp;

beforeAll(async () => {
  app = await launchApp();
});

afterAll(async () => {
  await app?.stop();
});

async function workspaces() {
  return (await app.niwa.list()).workspaces;
}

async function boardIds(workspaceId: string): Promise<string[]> {
  return (await workspaces()).find((w) => w.id === workspaceId)!.boards.map((b) => b.id);
}

test("workspace renameで名前が変わり、名前の一部で指定できる", async () => {
  const first = (await workspaces())[0]!.id;
  await app.niwa.ok(["workspace", "rename", "--workspace", first, "alpha-space"]);
  expect((await workspaces())[0]!.name).toBe("alpha-space");

  pickId(await app.niwa.ok(["workspace", "new"]), "workspace");
  expect((await workspaces()).find((w) => w.active)!.id).not.toBe(first);
  await app.niwa.ok(["workspace", "switch", "--workspace", "alpha"]);
  expect((await workspaces()).find((w) => w.active)!.id).toBe(first);
});

test("workspace renameに空文字列を渡すと名前を外す", async () => {
  const second = (await workspaces())[1]!.id;
  await app.niwa.ok(["workspace", "rename", "--workspace", second, "beta-space"]);
  expect((await workspaces())[1]!.name).toBe("beta-space");
  await app.niwa.ok(["workspace", "rename", "--workspace", second, ""]);
  expect((await workspaces())[1]!.name).toBeNull();
  await app.niwa.ok(["workspace", "rename", "--workspace", second, "beta-space"]);
});

test("workspace moveで並びが入れ替わる", async () => {
  const [first, second] = (await workspaces()).map((w) => w.id);
  await app.niwa.ok(["workspace", "move", "--workspace", second!, "--up"]);
  expect((await workspaces()).map((w) => w.id)).toEqual([second, first]);
  await app.niwa.ok(["workspace", "move", "--workspace", second!, "--down"]);
  expect((await workspaces()).map((w) => w.id)).toEqual([first, second]);
});

test("board renameで名前が変わり、空文字列で外せる", async () => {
  const workspace = (await workspaces()).find((w) => w.active)!;
  const boardId = workspace.boards[0]!.id;
  await app.niwa.ok(["board", "rename", "--board", boardId, "renamed-board"]);
  expect((await workspaces()).flatMap((w) => w.boards).find((b) => b.id === boardId)!.name).toBe(
    "renamed-board",
  );
  await app.niwa.ok(["board", "rename", "--board", boardId, ""]);
  expect(
    (await workspaces()).flatMap((w) => w.boards).find((b) => b.id === boardId)!.name,
  ).not.toBe("renamed-board");
});

test("board moveで並びが変わり、--to-workspaceで別のワークスペースへ移る", async () => {
  const workspace = (await workspaces()).find((w) => w.active)!;
  const first = workspace.boards[0]!.id;
  const second = pickId(await app.niwa.ok(["board", "new", "--name", "second"]), "board");
  expect(await boardIds(workspace.id)).toEqual([first, second]);

  await app.niwa.ok(["board", "move", "--board", second, "--up"]);
  expect(await boardIds(workspace.id)).toEqual([second, first]);
  await app.niwa.ok(["board", "move", "--board", second, "--down"]);
  expect(await boardIds(workspace.id)).toEqual([first, second]);

  const target = (await workspaces()).find((w) => w.id !== workspace.id)!;
  await app.niwa.ok(["board", "move", "--board", second, "--to-workspace", "beta"]);
  expect(await boardIds(workspace.id)).toEqual([first]);
  expect((await boardIds(target.id)).at(-1)).toBe(second);
  // 移した先でもタブのシェルは動き続ける
  const moved = (await workspaces()).flatMap((w) => w.boards).find((b) => b.id === second)!;
  await app.niwa.echoAndWait(moved.tabs[0]!.id, "moved-board-marker");
});

test("名前と並びは再起動後も残る", async () => {
  // IDは再起動で振り直されるため、名前の並びで比べる
  const shape = async () =>
    (await workspaces()).map((w) => ({ name: w.name, boards: w.boards.map((b) => b.name) }));
  const before = await shape();
  expect(before.map((w) => w.name)).toEqual(["alpha-space", "beta-space"]);
  // "second"は移動前から保存されているので、名前の有無だけで待つと移動の保存より先に
  // 再起動してしまう。移動先のワークスペースに入った保存を待つ
  await waitForPersisted(app, (text) => {
    const saved = JSON.parse(text) as {
      workspaces: { name?: string; boards: { name?: string }[] }[];
    };
    const beta = saved.workspaces.find((w) => w.name === "beta-space");
    return beta?.boards.some((b) => b.name === "second") === true;
  });
  await app.restart();
  expect(await shape()).toEqual(before);
});
