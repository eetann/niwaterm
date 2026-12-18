// PTYを誤ったサイズで起動しないこと。起動後にresizeで直しても、起動直後のSIGWINCHを
// 取りこぼしたTUIは誤ったサイズのまま固着するため、起動した瞬間のサイズを今のサイズと比べる
// （シェルは起動時のサイズを出してから素のシェルになるラッパーに差し替える）

import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchApp, type TestApp, waitForPersisted } from "../harness/app";
import { pickId } from "../harness/niwa";
import { currentSize, startSize, startSizeReportingShell } from "../harness/term-size";
import { waitFor } from "../harness/wait";

let app: TestApp;

beforeAll(async () => {
  app = await launchApp({
    config: (root) => ({ shell: { default: startSizeReportingShell(root) } }),
  });
});

afterAll(async () => {
  await app?.stop();
});

async function activeBoard() {
  const tree = await app.niwa.list();
  return tree.workspaces.find((w) => w.active)!.boards.find((b) => b.active)!;
}

/** 起動した瞬間のサイズが今のサイズと一致し、ありえないほど小さくないこと */
async function expectStartedWithFinalSize(tabId: string) {
  const start = await startSize(app.niwa, tabId);
  const now = await currentSize(app.niwa, tabId);
  expect(start).toEqual(now);
  expect(now.rows).toBeGreaterThan(5);
  expect(now.cols).toBeGreaterThan(20);
  return now;
}

test("起動直後の最初のタブは、確定したサイズでPTYが起動する", async () => {
  const tabId = (await activeBoard()).tabs[0]!.id;
  await expectStartedWithFinalSize(tabId);
});

test("tab newで作ったタブは、タブバーが出た後のサイズでPTYが起動する", async () => {
  // タブが2つになるとタブバーが出て、端末の行数が減る
  const tile = (await activeBoard()).tiles[0]!;
  const tabId = pickId(await app.niwa.ok(["tab", "new", "--tile", tile.id]), "tab");
  await expectStartedWithFinalSize(tabId);
});

test("背面のタブはリサイズを取りこぼさず、前面へ戻したときにタイルのサイズになる", async () => {
  const tile = (await activeBoard()).tiles[0]!;
  const foreground = tile.activeTabId;
  const background = tile.tabIds.find((id) => id !== foreground)!;
  const before = await currentSize(app.niwa, foreground);
  // 背面にいる間にタイルを分割して幅を変える
  await app.niwa.ok(["tile", "split", "--tile", tile.id, "--orientation", "vertical"]);
  const resized = await waitFor(
    async () => {
      const size = await currentSize(app.niwa, foreground);
      return size.cols < before.cols ? size : undefined;
    },
    { message: "分割したタイルの前面のタブが縮みませんでした" },
  );
  await app.niwa.ok(["tab", "switch", "--tab", background]);
  await waitFor(
    async () => {
      const size = await currentSize(app.niwa, background);
      return size.rows === resized.rows && size.cols === resized.cols;
    },
    { message: "前面へ戻した背面のタブがタイルのサイズになりませんでした" },
  );
});

test("tile splitで作ったタイルは、分割後のサイズでPTYが起動する", async () => {
  const original = (await activeBoard()).tiles.find((t) => t.tabIds.length === 1)!;
  const before = await currentSize(app.niwa, original.activeTabId);
  const out = await app.niwa.ok([
    "tile",
    "split",
    "--tile",
    original.id,
    "--orientation",
    "vertical",
  ]);
  const created = await expectStartedWithFinalSize(pickId(out, "tab"));
  // 分割元の分割前のサイズで起動していないこと
  expect(created.cols).toBeLessThan(before.cols);
});

test("popup openのシェルは、ポップアップのサイズでPTYが起動する", async () => {
  const tabId = pickId(await app.niwa.ok(["popup", "open"]), "tab");
  try {
    await expectStartedWithFinalSize(tabId);
  } finally {
    await app.niwa.ok(["popup", "close"]);
  }
});

test("window newで開いたウィンドウのシェルは、2x2ではなくウィンドウのサイズで起動する", async () => {
  const before = await app.niwa.list();
  const knownWorkspaces = new Set(before.workspaces.map((w) => w.id));
  const windowId = pickId(await app.niwa.ok(["window", "new"]), "window");
  try {
    // 開いたウィンドウがフォーカスを取ると、listはそのウィンドウの中身を返す
    const tabId = await waitFor(
      async () => {
        const tree = await app.niwa.list();
        const workspace = tree.workspaces.find((w) => !knownWorkspaces.has(w.id));
        return workspace?.boards[0]?.tabs[0]?.id;
      },
      { message: "開いたウィンドウのタブが見つかりませんでした" },
    );
    await expectStartedWithFinalSize(tabId);
  } finally {
    await app.niwa.ok(["window", "close", "--window", windowId]);
  }
});

// WindowsはConPTYがリサイズのたびに出力を返すうえ、DEC 2048をConPTYが仲介するので対象外
test.skipIf(process.platform === "win32")(
  "リサイズの報告（DEC 2048）は、プログラムが何も出力しなくてもすぐ届く",
  async () => {
    const tile = (await activeBoard()).tiles[0]!;
    const tabId = tile.activeTabId;
    const before = await currentSize(app.niwa, tabId);
    // 有効にした直後に今の大きさの報告が1つ届くので、それを読んでから2つ目（リサイズの分）を待つ
    await app.niwa.sendLine(
      tabId,
      `stty raw -echo; printf '\\033[?2048h'; IFS= read -r -d t a; printf 'WAIT%s' ING; IFS= read -r -d t b; printf '\\033[?2048l'; stty sane; echo; echo "REPORT=\${b#*8;}"`,
    );
    await app.niwa.waitForCapture(tabId, "WAITING");
    await app.niwa.ok(["tile", "split", "--tile", tile.id, "--orientation", "horizontal"]);
    const text = await app.niwa.waitForCapture(tabId, /REPORT=\d+;\d+/);
    const [, rows, cols] = /REPORT=(\d+);(\d+)/.exec(text)!;
    expect(Number(rows)).toBeLessThan(before.rows);
    expect({ rows: Number(rows), cols: Number(cols) }).toEqual(await currentSize(app.niwa, tabId));
  },
);

test("前回の状態から復元したタブは、復元後のレイアウトのサイズでPTYが起動する", async () => {
  const before = await activeBoard();
  const tileCount = before.tiles.length;
  expect(tileCount).toBeGreaterThan(1);
  // 保存されるのは骨格だけでIDは残らないため、タイルの数で保存を待つ
  await waitForPersisted(app, (text) => text.split('"kind": "leaf"').length - 1 === tileCount);
  await app.restart();
  const restored = await activeBoard();
  expect(restored.tiles).toHaveLength(tileCount);
  for (const tile of restored.tiles) {
    await expectStartedWithFinalSize(tile.activeTabId);
  }
});

test("表示していないBoardのタブも、表示したときと同じサイズでPTYが起動する", async () => {
  const tileCount = (await activeBoard()).tiles.length;
  await app.niwa.ok(["board", "new"]);
  // 分割したBoardと、前面になった新しいBoard（タイル1つ）の両方が保存されるのを待つ
  await waitForPersisted(app, (text) => text.split('"kind": "leaf"').length - 1 === tileCount + 1);
  await app.restart();
  const boards = (await app.niwa.list()).workspaces.flatMap((w) => w.boards);
  const hidden = boards.find((b) => b.tiles.length === tileCount)!;
  expect(hidden.active).toBe(false);
  const tabIds = hidden.tiles.map((t) => t.activeTabId);
  const starts = [];
  for (const id of tabIds) starts.push(await startSize(app.niwa, id));
  await app.niwa.ok(["board", "switch", "--board", hidden.id]);
  const shown = [];
  for (const id of tabIds) shown.push(await currentSize(app.niwa, id));
  expect(starts).toEqual(shown);
});
