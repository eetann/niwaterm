// レイアウトプリセットの書き方ごとの動き（closeOnExit・{{tab:<ref>}}・誤りのあるプリセット）と、
// 一覧・置き換え・起動時レイアウトの紐づけの付け外し

import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchApp, type TestApp } from "../harness/app";
import { pickId } from "../harness/niwa";
import { waitFor } from "../harness/wait";

let app: TestApp;

beforeAll(async () => {
  app = await launchApp({
    config: {
      layouts: {
        exits: {
          layout: {
            kind: "tile",
            tabs: [
              { vars: { e2e: "keep" }, command: "echo keep", focus: true },
              { vars: { e2e: "ok" }, command: "exit 0", closeOnExit: true },
              { vars: { e2e: "ng" }, command: "exit 3", closeOnExit: true },
            ],
          },
        },
        refs: {
          layout: {
            kind: "split",
            orientation: "vertical",
            first: { kind: "tile", tabs: [{ vars: { e2e: "target" }, ref: "target" }] },
            second: {
              kind: "tile",
              tabs: [{ vars: { e2e: "sender" }, command: 'echo "REF=[{{tab:target}}]"' }],
            },
          },
        },
        broken: {
          layout: {
            kind: "tile",
            tabs: [
              { command: "echo a", focus: true },
              { command: "echo b", focus: true },
            ],
          },
        },
      },
    },
  });
});

afterAll(async () => {
  await app?.stop();
});

async function boards() {
  return (await app.niwa.list()).workspaces.flatMap((w) => w.boards);
}

async function tabByRole(boardId: string, role: string) {
  return (await boards()).find((b) => b.id === boardId)?.tabs.find((t) => t.vars["e2e"] === role);
}

test("layout listに設定のプリセットとビルトインのemptyが並ぶ", async () => {
  const out = await app.niwa.ok(["layout", "list"]);
  for (const name of ["exits", "refs", "broken", "empty"]) expect(out).toContain(name);
});

test("closeOnExitのタブは成功すれば閉じ、失敗すれば出力を読めるよう残る", async () => {
  const boardId = pickId(await app.niwa.ok(["layout", "apply", "exits"]), "board");
  await waitFor(async () => (await tabByRole(boardId, "ok")) === undefined, {
    message: "成功したcloseOnExitのタブが閉じませんでした",
  });
  const failed = await waitFor(async () => {
    const tab = await tabByRole(boardId, "ng");
    return tab?.exited ? tab : undefined;
  });
  expect(failed.exited).toBe(true);
  expect(await tabByRole(boardId, "keep")).toBeDefined();
});

test("{{tab:<ref>}}は、開いたときの参照先のタブのidに置き換わる", async () => {
  const boardId = pickId(await app.niwa.ok(["layout", "apply", "refs"]), "board");
  const target = await waitFor(() => tabByRole(boardId, "target"));
  const sender = await waitFor(() => tabByRole(boardId, "sender"));
  await app.niwa.waitForCapture(sender.id, `REF=[${target.id}]`);
});

test("誤りのあるプリセットはエラーになり、Boardは増えない", async () => {
  const before = (await boards()).length;
  const result = await app.niwa.run(["layout", "apply", "broken"]);
  expect(result.code).not.toBe(0);
  expect(await boards()).toHaveLength(before);
});

test("board startupで起動時レイアウトを紐づけ、restoreに切り替え、外せる", async () => {
  const boardId = (await boards()).find((b) => b.active)!.id;
  await app.niwa.ok(["board", "startup", "layout", "--board", boardId, "--preset", "refs"]);
  let board = (await boards()).find((b) => b.id === boardId)!;
  expect(board.startup).toEqual({ preset: "refs", restoreMode: "layout" });

  await app.niwa.ok(["board", "startup", "restore", "--board", boardId]);
  board = (await boards()).find((b) => b.id === boardId)!;
  expect(board.startup).toEqual({ preset: "refs", restoreMode: "restore" });

  await app.niwa.ok(["board", "startup", "clear", "--board", boardId]);
  board = (await boards()).find((b) => b.id === boardId)!;
  expect(board.startup).toBeNull();
});

test("layout apply empty --replace-forceで今のBoardをタブ1つに片付ける", async () => {
  const board = (await boards()).find((b) => b.active)!;
  expect(board.tabs.length).toBeGreaterThan(1);
  await app.niwa.ok(["layout", "apply", "empty", "--replace-force"]);
  const after = (await boards()).find((b) => b.active)!;
  expect(after.tabs).toHaveLength(1);
  expect(after.tiles).toHaveLength(1);
  await app.niwa.echoAndWait(after.tabs[0]!.id, "after-empty-marker");
});
