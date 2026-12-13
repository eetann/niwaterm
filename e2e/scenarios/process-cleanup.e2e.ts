// コマンドを実行中のまま、タブ・タイル・Board・ワークスペース・ウィンドウを閉じると、
// シェルも実行中のコマンドも止まること（止まらないと、閉じたはずのコマンドが裏で動き続ける）

import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchApp, type TestApp } from "../harness/app";
import { pickId } from "../harness/niwa";
import { pickBracketed, spawnChildAndReportCommand } from "../harness/shell";
import { waitFor } from "../harness/wait";

const LABEL = "PIDS";

let app: TestApp;

beforeAll(async () => {
  app = await launchApp();
});

afterAll(async () => {
  await app?.stop();
});

async function activeBoard() {
  const tree = await app.niwa.list();
  const workspace = tree.workspaces.find((w) => w.active)!;
  return workspace.boards.find((b) => b.active)!;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** タブで子プロセスを起こし、シェルと子のPIDを返す */
async function startChild(tabId: string): Promise<number[]> {
  await app.niwa.sendLine(tabId, spawnChildAndReportCommand(LABEL));
  const text = await app.niwa.waitForCapture(tabId, (t) => pickBracketed(t, LABEL) !== undefined, {
    timeoutMs: 30_000,
  });
  const pids = pickBracketed(text, LABEL)!.split(",").map(Number);
  expect(pids).toHaveLength(2);
  for (const pid of pids) expect(isAlive(pid)).toBe(true);
  return pids;
}

async function expectAllStopped(pids: number[]): Promise<void> {
  await waitFor(() => pids.every((pid) => !isAlive(pid)), {
    message: `閉じた後もプロセスが残っています: ${pids.filter(isAlive).join(",")}`,
  });
}

test("タブを閉じると、そのタブで実行中のコマンドも止まる", async () => {
  const tileId = (await activeBoard()).tiles[0]!.id;
  const tabId = pickId(await app.niwa.ok(["tab", "new", "--tile", tileId]), "tab");
  const pids = await startChild(tabId);
  await app.niwa.ok(["tab", "close", "--tab", tabId]);
  await expectAllStopped(pids);
});

test("タイルの最後のタブを閉じてタイルが消えると、実行中のコマンドも止まる", async () => {
  const before = await activeBoard();
  const split = await app.niwa.ok(["tile", "split", "--tile", before.tiles[0]!.id]);
  const tileId = pickId(split, "tile");
  const pids = await startChild(pickId(split, "tab"));
  await app.niwa.ok(["tab", "close", "--tab", pickId(split, "tab")]);
  expect((await activeBoard()).tiles.some((t) => t.id === tileId)).toBe(false);
  await expectAllStopped(pids);
});

test("Boardを閉じると、その中の全タブで実行中のコマンドが止まる", async () => {
  const boardId = pickId(await app.niwa.ok(["board", "new"]), "board");
  const board = await activeBoard();
  expect(board.id).toBe(boardId);
  const split = await app.niwa.ok(["tile", "split", "--tile", board.tiles[0]!.id]);
  const pids = [
    ...(await startChild(board.tabs[0]!.id)),
    ...(await startChild(pickId(split, "tab"))),
  ];
  await app.niwa.ok(["board", "close", "--board", boardId]);
  await expectAllStopped(pids);
});

test("ワークスペースを閉じると、その中の全Boardで実行中のコマンドが止まる", async () => {
  const workspaceId = pickId(await app.niwa.ok(["workspace", "new"]), "workspace");
  const first = await activeBoard();
  const pids = await startChild(first.tabs[0]!.id);
  // 背面に回るBoardのタブも止まること
  await app.niwa.ok(["board", "new"]);
  pids.push(...(await startChild((await activeBoard()).tabs[0]!.id)));
  await app.niwa.ok(["workspace", "close", "--workspace", workspaceId]);
  await expectAllStopped(pids);
});

test("ウィンドウを閉じると、その中のタブで実行中のコマンドが止まる", async () => {
  const known = new Set((await app.niwa.list()).workspaces.map((w) => w.id));
  const windowId = pickId(await app.niwa.ok(["window", "new"]), "window");
  let closed = false;
  try {
    // 開いたウィンドウがフォーカスを取ると、listはそのウィンドウの中身を返す
    const tabId = await waitFor(
      async () => {
        const tree = await app.niwa.list();
        return tree.workspaces.find((w) => !known.has(w.id))?.boards[0]?.tabs[0]?.id;
      },
      { message: "開いたウィンドウのタブが見つかりませんでした" },
    );
    const pids = await startChild(tabId);
    await app.niwa.ok(["window", "close", "--window", windowId]);
    closed = true;
    await expectAllStopped(pids);
  } finally {
    if (!closed) await app.niwa.run(["window", "close", "--window", windowId]);
  }
});
