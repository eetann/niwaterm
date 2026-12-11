// タブ変数（`tab var`）とタブの居場所（`tab show`）。値はタブごとに持ち、再起動しても残る。
// タブの中から叩くと`--tab`を省いても自分のタブが対象になる

import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchApp, type TestApp, waitForPersisted } from "../harness/app";
import { pickId } from "../harness/niwa";
import { pickBracketed } from "../harness/shell";

let app: TestApp;

beforeAll(async () => {
  app = await launchApp({ cliOnPath: true });
});

afterAll(async () => {
  await app?.stop();
});

async function activeBoard() {
  const tree = await app.niwa.list();
  return tree.workspaces.find((w) => w.active)!.boards.find((b) => b.active)!;
}

/** タブの中でコマンドを実行し、その出力を`<label>=[...]`で囲んで読み取る */
async function runInTab(tabId: string, label: string, command: string): Promise<string> {
  await app.niwa.sendLine(tabId, `echo "${label}=[$(${command})]"`);
  const text = await app.niwa.waitForCapture(tabId, (t) => pickBracketed(t, label) !== undefined);
  return pickBracketed(text, label)!;
}

test("tab var set/get/listで、指定したタブの変数を読み書きできる", async () => {
  const tabId = (await activeBoard()).tabs[0]!.id;
  await app.niwa.ok(["tab", "var", "set", "--tab", tabId, "role", "editor"]);
  await app.niwa.ok(["tab", "var", "set", "--tab", tabId, "note", "a b"]);
  expect((await app.niwa.ok(["tab", "var", "get", "--tab", tabId, "role"])).trim()).toBe("editor");
  const listed = (await app.niwa.ok(["tab", "var", "list", "--tab", tabId])).trim().split("\n");
  expect(listed).toContain("role=editor");
  expect(listed).toContain("note=a b");
  expect((await app.niwa.findTab(tabId))?.vars["role"]).toBe("editor");
});

test("タブの中からは--tabを省いても自分のタブの変数を読み書きする", async () => {
  const board = await activeBoard();
  const tabId = board.tabs[0]!.id;
  const other = pickId(await app.niwa.ok(["tab", "new", "--tile", board.tiles[0]!.id]), "tab");
  await app.niwa.sendLine(other, "niwa tab var set role inner");
  expect(await app.niwa.waitForTabVar(other, "role")).toBe("inner");
  // 別のタブの値は書き換わらない
  expect((await app.niwa.findTab(tabId))?.vars["role"]).toBe("editor");
  expect(await runInTab(other, "GOT", "niwa tab var get role")).toBe("inner");
});

test("tab var findは同じBoardのタブだけを探す", async () => {
  const board = await activeBoard();
  const editor = board.tabs.find((t) => t.vars["role"] === "editor")!.id;
  const otherBoard = pickId(await app.niwa.ok(["board", "new", "--name", "other"]), "board");
  const otherTab = (await app.niwa.list()).workspaces
    .flatMap((w) => w.boards)
    .find((b) => b.id === otherBoard)!.tabs[0]!.id;
  await app.niwa.ok(["tab", "var", "set", "--tab", otherTab, "role", "editor"]);

  const found = await app.niwa.ok(["tab", "var", "find", "--board", board.id, "role", "editor"]);
  expect(found.trim().split("\n")).toEqual([editor]);
  const foundOther = await app.niwa.ok([
    "tab",
    "var",
    "find",
    "--board",
    otherBoard,
    "role",
    "editor",
  ]);
  expect(foundOther.trim().split("\n")).toEqual([otherTab]);
  await app.niwa.ok(["board", "switch", "--board", board.id]);
});

test("tab showはタブの居場所を出し、--fieldで1項目だけ、--jsonでJSONを出す", async () => {
  const board = await activeBoard();
  const tab = board.tabs[0]!;
  const workspaceId = (await app.niwa.list()).workspaces.find((w) => w.active)!.id;
  const text = await app.niwa.ok(["tab", "show", "--tab", tab.id]);
  expect(text).toContain(`workspace.id: ${workspaceId}`);
  expect(text).toContain(`board.id: ${board.id}`);
  expect(text).toContain(`tile.id: ${tab.tileId}`);
  expect(text).toContain(`tab.id: ${tab.id}`);
  expect((await app.niwa.ok(["tab", "show", "--tab", tab.id, "--field", "board.id"])).trim()).toBe(
    board.id,
  );
  const json = JSON.parse(await app.niwa.ok(["tab", "show", "--tab", tab.id, "--json"]));
  expect(json.board.id).toBe(board.id);
  expect(json.tab.id).toBe(tab.id);
  // タブの中からは自分のタブの居場所が出る
  expect(await runInTab(tab.id, "WHERE", "niwa tab show --field tab.id")).toBe(tab.id);
});

test("タブ変数は再起動しても残る", async () => {
  await waitForPersisted(app, (text) => text.includes('"note"'));
  await app.restart();
  // タブのIDは再起動で振り直されるため、変数の中身で探す
  const tabs = (await app.niwa.list()).workspaces.flatMap((w) => w.boards).flatMap((b) => b.tabs);
  const restored = tabs.find((t) => t.vars["note"] === "a b");
  expect(restored?.vars["role"]).toBe("editor");
  expect(tabs.some((t) => t.vars["role"] === "inner")).toBe(true);
});
