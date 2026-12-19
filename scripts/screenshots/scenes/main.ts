// トップページの多くの画像で使う画面。サイドバーに3つのBoardを並べ、作業中のBoardを
// nvim・シェル・Claude Code（作り物）の3分割にする。

import { pickId } from "../../../e2e/harness/niwa";
import { baseConfig, type Scene, type Shot } from "../shot";

/** 画面を組み立てる。返すのは各タブのID */
export async function buildMain(shot: Shot) {
  const niwa = shot.app.niwa;
  const tree = await niwa.list();
  const workspace = tree.workspaces[0]!;
  const board = workspace.boards[0]!;
  const editor = await shot.firstTab();
  await niwa.ok(["workspace", "rename", "--workspace", workspace.id, "dev"]);
  await niwa.ok(["board", "rename", "--board", board.id, "api-refactor"]);
  await niwa.ok(["board", "phase", "set", "--board", board.id, "implement"]);
  await shot.waitForPrompt(editor);

  const claude = await shot.split(await shot.tileOf(editor), "vertical");
  const terminal = await shot.split(await shot.tileOf(editor), "horizontal");
  await niwa.ok([
    "tile",
    "resize",
    "--tile",
    await shot.tileOf(terminal),
    "--direction",
    "up",
    "--amount",
    "0.2",
  ]);
  await shot.waitForPrompt(claude);
  await shot.waitForPrompt(terminal);

  // 設定ファイルは作業ディレクトリの外へ写してから開く（nvimの窓の名前を素のファイル名にするため）。
  // シェルの作業ディレクトリを変えるとサイドバーのブランチ表示が消えるので、サブシェルで移る。
  // 写した先では型が解決できずLSPの警告が並ぶため、診断の表示を切る
  await shot.type(
    editor,
    `mkdir -p /tmp/niwa-shots && cp ${shot.fixture("niwaterm.config.ts")} /tmp/niwa-shots/ && (cd /tmp/niwa-shots && nvim -c 'lua vim.diagnostic.enable(false)' niwaterm.config.ts)`,
  );
  await shot.waitFor(editor, "defineConfig({");
  await shot.type(claude, `clear && bash ${shot.fixture("fake-claude.sh")} work`);
  await shot.waitFor(claude, "auto mode on");
  await shot.type(terminal, "clear");

  // 承認待ちのBoardと、作業を終えたBoard
  const docs = await addBoard(shot, workspace.id, "docs-site");
  await niwa.ok(["board", "phase", "set", "--board", docs.board, "review"]);
  await setAgent(shot, docs.tab, "blocked", "Bash(bun run build)の実行を許可しますか");
  await shot.type(docs.tab, `clear && bash ${shot.fixture("fake-claude.sh")} blocked`);
  const main = await addBoard(shot, workspace.id, "main");
  await setAgent(shot, main.tab, "idle", "レビューの指摘を反映した");
  // 作業中のBoardのタブはnvim・Claude Codeが前に出ていて、シェル統合がブランチを書き込めない
  for (const tab of [editor, claude]) {
    await niwa.ok(["tab", "var", "set", "--tab", tab, "branch", "dev"]);
  }

  await niwa.ok(["board", "switch", "--board", board.id]);
  await niwa.ok(["tile", "focus", "--tile", await shot.tileOf(editor)]);
  // サイドバーのブランチ表示や画面の描き直しが落ち着くのを待つ
  await shot.sleep(2000);
  return { editor, terminal, claude };
}

export async function addBoard(shot: Shot, workspaceId: string, name: string) {
  const niwa = shot.app.niwa;
  const board = pickId(
    await niwa.ok([
      "board",
      "new",
      "--workspace",
      workspaceId,
      "--name",
      name,
      "--cwd",
      shot.wsl.cwd,
    ]),
    "board",
  );
  const tab = await waitForFirstTab(shot, board);
  await shot.waitForPrompt(tab);
  return { board, tab };
}

async function waitForFirstTab(shot: Shot, boardId: string): Promise<string> {
  for (;;) {
    const tree = await shot.app.niwa.list();
    const tab = tree.workspaces.flatMap((w) => w.boards).find((b) => b.id === boardId)?.tabs[0];
    if (tab) return tab.id;
    await shot.sleep(200);
  }
}

export async function setAgent(shot: Shot, tabId: string, status: string, text: string) {
  const niwa = shot.app.niwa;
  await niwa.ok(["tab", "var", "set", "--tab", tabId, "agent", "claude-code"]);
  await niwa.ok(["tab", "var", "set", "--tab", tabId, "agent_status", status]);
  await niwa.ok(["tab", "var", "set", "--tab", tabId, "agent_status_text", text]);
}

export const main: Scene = {
  name: "main",
  width: 1480,
  height: 900,
  config: (ctx) => baseConfig(ctx),
  setup: async (shot) => {
    await buildMain(shot);
  },
  outputs: [
    {
      path: "apps/website/public/screenshots/config.png",
      crop: { x: 216, y: 8, width: 624, height: 380 },
    },
    {
      path: "apps/website/public/screenshots/agent.png",
      crop: { x: 0, y: 0, width: 560, height: 340 },
    },
    {
      path: "apps/website/public/screenshots/jump.png",
      before: async (shot) => {
        await shot.window.keys("ctrl+b f");
        await shot.sleep(500);
      },
    },
    { path: "apps/website/src/assets/jump-hint.png" },
    {
      path: "apps/website/public/screenshots/workspace.png",
      before: async (shot) => {
        await shot.window.keys("esc");
        await shot.app.niwa.ok([
          "popup",
          "open",
          "--width",
          "80",
          "--height",
          "80",
          "--",
          "lazygit",
        ]);
        await shot.sleep(4000);
      },
    },
  ],
};
