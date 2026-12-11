// Boardに付ける属性（作業フェーズ・紐づけたワークツリー・コマンドの再実行の切り替え）と、
// それに従って新しいタブが開く場所。属性は再起動後も残る

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { launchApp, type TestApp, waitForPersisted } from "../harness/app";
import { pickId } from "../harness/niwa";
import { cwdCommand, pickBracketed } from "../harness/shell";

let app: TestApp;
let worktreeDir: string;
let homeDir: string;

beforeAll(async () => {
  app = await launchApp({
    config: (root) => {
      worktreeDir = join(root, "wt");
      homeDir = join(root, "home");
      mkdirSync(worktreeDir);
      mkdirSync(homeDir);
      return {
        board: {
          naming: "sequential",
          newTabCwd: "worktree",
          phases: [{ id: "implement", label: "実装" }, { id: "review" }],
        },
        workspace: { defaultCwd: homeDir },
      };
    },
  });
});

afterAll(async () => {
  await app?.stop();
});

async function boards() {
  return (await app.niwa.list()).workspaces.flatMap((w) => w.boards);
}

async function activeBoard() {
  const tree = await app.niwa.list();
  return tree.workspaces.find((w) => w.active)!.boards.find((b) => b.active)!;
}

function samePath(actual: string, expected: string): boolean {
  const normalize = (path: string) => {
    const real = realpathSync.native(path);
    return process.platform === "win32" ? real.toLowerCase() : real;
  };
  return normalize(actual) === normalize(expected);
}

async function tabCwd(tabId: string): Promise<string> {
  await app.niwa.sendLine(tabId, cwdCommand("CWD"));
  const text = await app.niwa.waitForCapture(tabId, (t) => Boolean(pickBracketed(t, "CWD")));
  return pickBracketed(text, "CWD")!;
}

test("名前を付けていないBoardには、board.namingの連番の名前が付く", async () => {
  const board = await activeBoard();
  expect(board.autoName).toMatch(/\d/);
  const second = pickId(await app.niwa.ok(["board", "new"]), "board");
  const created = (await boards()).find((b) => b.id === second)!;
  expect(created.autoName).toMatch(/\d/);
  expect(created.autoName).not.toBe(board.autoName);
  await app.niwa.ok(["board", "close", "--board", second]);
});

test("board phase set/show/clearで作業フェーズを付け外しする", async () => {
  const boardId = (await activeBoard()).id;
  await app.niwa.ok(["board", "phase", "set", "--board", boardId, "implement"]);
  expect((await app.niwa.ok(["board", "phase", "show", "--board", boardId])).trim()).toBe(
    "implement",
  );
  expect((await activeBoard()).phase).toBe("implement");
  await app.niwa.ok(["board", "phase", "clear", "--board", boardId]);
  expect((await app.niwa.ok(["board", "phase", "show", "--board", boardId])).trim()).toBe("");
  // 設定のphasesに無い値も付けられる
  await app.niwa.ok(["board", "phase", "set", "--board", boardId, "custom-phase"]);
  expect((await activeBoard()).phase).toBe("custom-phase");
});

test("board resume set/show/clearで、そのBoardだけ再実行を切り替える", async () => {
  const boardId = (await activeBoard()).id;
  expect((await app.niwa.ok(["board", "resume", "show", "--board", boardId])).trim()).toBe("");
  await app.niwa.ok(["board", "resume", "set", "--board", boardId, "off"]);
  expect((await app.niwa.ok(["board", "resume", "show", "--board", boardId])).trim()).toBe("off");
  await app.niwa.ok(["board", "resume", "clear", "--board", boardId]);
  expect((await app.niwa.ok(["board", "resume", "show", "--board", boardId])).trim()).toBe("");
  await app.niwa.ok(["board", "resume", "set", "--board", boardId, "on"]);
});

test("board worktree setで紐づけると、新しいタブ・タイル・ポップアップがそのディレクトリで開く", async () => {
  const board = await activeBoard();
  await app.niwa.ok(["board", "worktree", "set", "--board", board.id, worktreeDir]);
  const shown = await app.niwa.ok(["board", "worktree", "show", "--board", board.id]);
  expect(shown).toContain(`board: ${board.id}`);
  expect(samePath((await activeBoard()).worktreePath!, worktreeDir)).toBe(true);

  const tabId = pickId(await app.niwa.ok(["tab", "new", "--tile", board.tiles[0]!.id]), "tab");
  expect(samePath(await tabCwd(tabId), worktreeDir)).toBe(true);
  const split = await app.niwa.ok(["tile", "split", "--tile", board.tiles[0]!.id]);
  expect(samePath(await tabCwd(pickId(split, "tab")), worktreeDir)).toBe(true);
  const popup = pickId(await app.niwa.ok(["popup", "open"]), "tab");
  expect(samePath(await tabCwd(popup), worktreeDir)).toBe(true);
  await app.niwa.ok(["popup", "close"]);
});

test("Boardの属性は再起動後も残る", async () => {
  await waitForPersisted(
    app,
    (text) => text.includes("custom-phase") && text.includes('"resume"') && text.includes("wt"),
  );
  await app.restart();
  const board = (await boards()).find((b) => b.phase === "custom-phase");
  expect(board).toBeDefined();
  expect(samePath(board!.worktreePath!, worktreeDir)).toBe(true);
  expect((await app.niwa.ok(["board", "resume", "show", "--board", board!.id])).trim()).toBe("on");
});

test("board worktree clearで紐づけを外す", async () => {
  const boardId = (await activeBoard()).id;
  await app.niwa.ok(["board", "worktree", "clear", "--board", boardId]);
  expect((await activeBoard()).worktreePath).toBeNull();
  expect(await app.niwa.ok(["board", "worktree", "show", "--board", boardId])).toContain(
    "worktree: none",
  );
});

test("新しいワークスペースの最初のタブはworkspace.defaultCwdで開く", async () => {
  pickId(await app.niwa.ok(["workspace", "new"]), "workspace");
  const tabId = (await activeBoard()).tabs[0]!.id;
  expect(samePath(await tabCwd(tabId), homeDir)).toBe(true);
});

test("ワークスペースが2つ以上あれば、Boardを全部閉じてもワークスペースは残る", async () => {
  const tree = await app.niwa.list();
  const workspace = tree.workspaces.find((w) => w.active)!;
  for (const board of workspace.boards) {
    await app.niwa.ok(["board", "close", "--board", board.id]);
  }
  const after = (await app.niwa.list()).workspaces.find((w) => w.id === workspace.id);
  expect(after).toBeDefined();
  expect(after!.boards).toHaveLength(0);
});
