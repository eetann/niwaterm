// ほかのファイルに収まらない機能: ベルの印と`niwa.on("bell")`、文字の大きさ、
// Claude Codeのプロンプトの一覧、設定ディレクトリの初期化

import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { js, launchApp, type TestApp } from "../harness/app";
import { pickId } from "../harness/niwa";
import { bellCommand } from "../harness/shell";
import { resolveCli } from "../harness/target";
import { waitFor } from "../harness/wait";

let app: TestApp;

beforeAll(async () => {
  app = await launchApp({
    config: {
      // 表示中のタブで鳴ったベルだけを差し替え、ほかはいつもの動き（印と通知）に任せる
      keybindings: js(`(niwa) => {
        niwa.on("bell", (event) => {
          if (!event.visible) return niwa.bell.default(event);
          niwa.tab.var.set(event.tabId, "bell_event", JSON.stringify({
            tileId: event.tileId,
            boardId: event.boardId,
            workspaceId: event.workspaceId,
          }));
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

test('niwa.on("bell")の関数に、鳴ったタブの居場所が渡る', async () => {
  const board = await activeBoard();
  const tab = board.tabs[0]!;
  await app.niwa.sendLine(tab.id, bellCommand());
  const event = JSON.parse(await app.niwa.waitForTabVar(tab.id, "bell_event"));
  expect(event).toEqual({
    tileId: tab.tileId,
    boardId: board.id,
    workspaceId: (await app.niwa.list()).workspaces.find((w) => w.active)!.id,
  });
});

test("見ていないタブで鳴ったベルは印（タブ変数bell）が付き、表示すると消える", async () => {
  const board = await activeBoard();
  const background = board.tabs[0]!.id;
  const front = pickId(await app.niwa.ok(["tab", "new", "--tile", board.tiles[0]!.id]), "tab");
  await app.niwa.echoAndWait(front, "front-tab-ready");
  // 背面のタブで、少し待ってからベルを鳴らす
  const delayed =
    process.platform === "win32" ? `Start-Sleep 1; ${bellCommand()}` : `sleep 1; ${bellCommand()}`;
  await app.niwa.ok(["tab", "switch", "--tab", background]);
  await app.niwa.sendLine(background, delayed);
  await app.niwa.ok(["tab", "switch", "--tab", front]);
  await app.niwa.waitForTabVar(background, "bell");
  await app.niwa.ok(["tab", "switch", "--tab", background]);
  await waitFor(async () => (await app.niwa.findTab(background))?.vars["bell"] === undefined, {
    message: "表示してもベルの印が消えませんでした",
  });
});

test("font-sizeで文字を大きく・小さくし、resetで設定の大きさへ戻す", async () => {
  const size = (out: string) => Number(/font size: (\d+(?:\.\d+)?)px/.exec(out)?.[1]);
  const base = size(await app.niwa.ok(["font-size", "reset"]));
  const bigger = size(await app.niwa.ok(["font-size", "increase"]));
  expect(bigger).toBeGreaterThan(base);
  await app.niwa.ok(["font-size", "decrease"]);
  const smaller = size(await app.niwa.ok(["font-size", "decrease"]));
  expect(smaller).toBeLessThan(base);
  expect(size(await app.niwa.ok(["font-size", "reset"]))).toBe(base);
});

test("claude prompt listは、タブ変数agent_transcriptの会話記録からプロンプトを並べる", async () => {
  const tabId = (await activeBoard()).tabs[0]!.id;
  const transcript = join(app.root, "transcript.jsonl");
  const user = (uuid: string, text: string) => ({
    type: "user",
    uuid,
    promptSource: "typed",
    message: { role: "user", content: text },
  });
  const reply = {
    type: "assistant",
    message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
  };
  writeFileSync(
    transcript,
    [user("uuid-1", "first prompt"), reply, user("uuid-2", "second prompt"), reply]
      .map((row) => JSON.stringify(row))
      .join("\n"),
  );
  await app.niwa.ok(["tab", "var", "set", "--tab", tabId, "agent_transcript", transcript]);
  const listed = JSON.parse(
    await app.niwa.ok(["claude", "prompt", "list", "--tab", tabId, "--json"]),
  );
  expect(JSON.stringify(listed)).toContain("uuid-1");
  expect(JSON.stringify(listed)).toContain("second prompt");
  const shown = await app.niwa.ok(["claude", "prompt", "show", "--tab", tabId, "--prompt", "2"]);
  expect(shown).toContain("second prompt");
  expect(shown).not.toContain("first prompt");
});

test("initは設定ディレクトリに設定ファイルを置き、2回目は書き換えない", async () => {
  const dir = mkdtempSync(join(tmpdir(), "niwa-e2e-init-"));
  try {
    const run = async () => {
      const proc = Bun.spawn([...resolveCli(), "init"], {
        env: { ...process.env, NIWATERM_CONFIG_DIR: dir },
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      expect(await proc.exited).toBe(0);
    };
    await run();
    const configPath = join(dir, "niwaterm.config.ts");
    expect(existsSync(configPath)).toBe(true);
    expect(existsSync(join(dir, "tsconfig.json"))).toBe(true);
    writeFileSync(configPath, "// edited\n");
    await run();
    expect(readFileSync(configPath, "utf8")).toBe("// edited\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
