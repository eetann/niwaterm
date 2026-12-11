// タブのプロセスの起動・終了まわり。非アクティブなBoard、PTY起動待ちのタブへの操作、
// プロセスの終了でタブ・Boardが消えるか残るか

import { afterAll, beforeAll, expect, test } from "bun:test";
import { js, launchApp, type TestApp } from "../harness/app";
import { pickId } from "../harness/niwa";
import { bellCommand, echoAndStayCommand } from "../harness/shell";
import { waitFor } from "../harness/wait";

const EXIT_NOTICE = "プロセスが終了しました (exit code 3)";

let app: TestApp;

beforeAll(async () => {
  // ベルを鳴らしたタブのタイルを分割し、PTYの起動を待たずに新しいタブをコマンド付きで起動し直す
  // （分割直後のタブはwebviewの実測サイズが届くまでPTYの起動を保留している）
  app = await launchApp({
    config: {
      keybindings: js(`(niwa) => {
        niwa.on("bell", (event) => {
          niwa.tab.show(event.tabId);
          const created = niwa.tile.split({ orientation: "vertical" });
          if (!created) return;
          niwa.tab.respawn(created.tabId, { command: ${JSON.stringify(echoAndStayCommand("respawned-pending"))} });
          niwa.tab.var.set(event.tabId, "respawned_tab", created.tabId);
        });
      }`),
    },
  });
});

afterAll(async () => {
  await app?.stop();
});

async function activeBoard() {
  const tree = await app.niwa.list();
  return tree.workspaces.find((w) => w.active)!.boards.find((b) => b.active)!;
}

test("最後の1タブをtab restartしてもタブ・アプリが閉じず、新しいシェルが動く", async () => {
  const tabId = (await activeBoard()).tabs[0]!.id;
  await app.niwa.echoAndWait(tabId, "before-restart");
  await app.niwa.ok(["tab", "restart", "--tab", tabId]);
  // 再起動前のプロセスの終了を、タブのプロセスが終わったものとして扱わない
  await app.niwa.waitForCapture(tabId, (text) => !text.includes("before-restart"));
  await app.niwa.echoAndWait(tabId, "after-restart");
  expect((await activeBoard()).tabs.map((t) => t.id)).toEqual([tabId]);
  expect(await app.niwa.run(["ping"])).toMatchObject({ code: 0 });
});

test("PTYの起動を保留しているタブへのniwa.tab.respawnが、起動時に反映される", async () => {
  const trigger = (await activeBoard()).tabs[0]!.id;
  await app.niwa.sendLine(trigger, bellCommand());
  const respawned = await app.niwa.waitForTabVar(trigger, "respawned_tab");
  await app.niwa.waitForCapture(respawned, "respawned-pending");
  await app.niwa.ok(["tab", "close", "--tab", respawned]);
});

test("非アクティブなBoardに作ったタブもPTYが起動し、send-keys・captureが効く", async () => {
  const original = await activeBoard();
  const created = pickId(await app.niwa.ok(["board", "new"]), "board");
  await app.niwa.ok(["board", "switch", "--board", original.id]);
  const inactive = (await app.niwa.list()).workspaces
    .find((w) => w.active)!
    .boards.find((b) => b.id === created)!;
  expect(inactive.active).toBe(false);
  const tabId = pickId(await app.niwa.ok(["tab", "new", "--tile", inactive.tiles[0]!.id]), "tab");
  await app.niwa.echoAndWait(tabId, "inactive-board-new-tab");
  await app.niwa.ok(["board", "close", "--board", created]);
});

test("シェルが異常終了したタブは閉じずに残り、Boardも消えない", async () => {
  const boardId = pickId(await app.niwa.ok(["board", "new"]), "board");
  const board = await activeBoard();
  expect(board.id).toBe(boardId);
  const tabId = board.tabs[0]!.id;
  await app.niwa.echoAndWait(tabId, "before-exit");
  await app.niwa.sendLine(tabId, "exit 3");
  await app.niwa.waitForCapture(tabId, EXIT_NOTICE);
  const after = await activeBoard();
  expect(after.id).toBe(boardId);
  expect(after.tabs.find((t) => t.id === tabId)?.exited).toBe(true);
});

test("終了したタブの案内は、リサイズしても消えない", async () => {
  const board = await activeBoard();
  const exited = board.tabs.find((t) => t.exited)!;
  await app.niwa.ok(["tile", "split", "--tile", exited.tileId, "--orientation", "vertical"]);
  await waitFor(async () => (await activeBoard()).tiles.length === 2);
  // 分割で幅が変わった後も案内が残っていること（再描画で消えない）
  await app.niwa.waitForCapture(exited.id, EXIT_NOTICE);
  // 案内のとおり、キーを押すとそのタブが閉じる
  await app.niwa.ok(["tab", "send-keys", "--tab", exited.id, "--", "x"]);
  await waitFor(async () => !(await activeBoard()).tabs.some((t) => t.id === exited.id), {
    message: "終了したタブがキー入力で閉じませんでした",
  });
});
