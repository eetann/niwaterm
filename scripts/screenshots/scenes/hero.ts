// トップページのhero。夕方の海の写真をウィンドウの後ろに敷き、背景を透かして撮る。
// 作業中のBoardはレイアウトプリセットで組む（タブに名前を付けられるのはプリセットだけのため）。

import { pickId, type ListTree } from "../../../e2e/harness/niwa";
import { baseConfig, type Scene, type SceneContext } from "../shot";
import { addBoard, setAgent } from "./main";

function heroLayout(ctx: SceneContext) {
  const repo = ctx.wsl.cwd;
  const fixtures = `${repo}/scripts/screenshots/fixtures`;
  const nvim = "nvim -c 'lua vim.diagnostic.enable(false)'";
  // commandはシェルへ打ち込まれる。WSLのシェルの起動を待ってから送る
  const delay = 1500;
  return {
    layout: {
      kind: "split",
      orientation: "vertical",
      ratio: 0.55,
      first: {
        kind: "split",
        orientation: "horizontal",
        ratio: 0.72,
        first: {
          kind: "tile",
          activeTab: 0,
          tabs: [
            {
              name: "editor",
              focus: true,
              delay,
              // シェルの作業ディレクトリを変えるとサイドバーのブランチ表示が消えるので、サブシェルで移る
              command: `cd ${repo} && mkdir -p /tmp/niwa-shots && cp ${fixtures}/niwaterm.config.ts /tmp/niwa-shots/ && (cd /tmp/niwa-shots && ${nvim} niwaterm.config.ts)`,
            },
            { name: "server", delay, command: `cd ${repo} && clear` },
            { name: "docs", url: "https://eetann.github.io/niwaterm/" },
          ],
        },
        second: {
          kind: "tile",
          tabs: [{ name: "shell", delay, command: `cd ${repo} && clear` }],
        },
      },
      second: {
        kind: "split",
        orientation: "horizontal",
        ratio: 0.66,
        first: {
          kind: "tile",
          tabs: [
            {
              name: "claude",
              delay,
              vars: { agent: "claude-code" },
              command: `cd ${repo} && clear && bash ${fixtures}/fake-claude.sh work`,
            },
          ],
        },
        second: {
          kind: "tile",
          tabs: [
            {
              name: "prompt",
              ref: "prompt",
              delay,
              command: `cd /tmp/niwa-shots && ${nvim} prompt.md`,
            },
          ],
        },
      },
    },
  };
}

function findTab(tree: ListTree, name: string): string {
  const tab = tree.workspaces
    .flatMap((w) => w.boards)
    .flatMap((b) => b.tabs)
    .find((t) => t.name === name);
  if (!tab) throw new Error(`${name}のタブが見つかりません`);
  return tab.id;
}

export const hero: Scene = {
  name: "hero",
  width: 1480,
  height: 900,
  // 背景を透かす設定はウィンドウを作るときにしか効かないので、起動時から透かしておく
  config: (ctx) =>
    baseConfig(ctx, {
      appearance: { backgroundOpacity: 0.93 },
      layouts: { hero: heroLayout(ctx) },
    }),
  setup: async (shot) => {
    const niwa = shot.app.niwa;
    const tree = await niwa.list();
    const workspace = tree.workspaces[0]!;
    const board = workspace.boards[0]!;
    await shot.firstTab();
    await niwa.ok(["workspace", "rename", "--workspace", workspace.id, "dev"]);

    // 承認待ちのBoardと、作業を終えたBoard
    const docs = await addBoard(shot, workspace.id, "docs-site");
    await niwa.ok(["board", "phase", "set", "--board", docs.board, "review"]);
    await setAgent(shot, docs.tab, "blocked", "Bash(bun run build)の実行を許可しますか");
    const main = await addBoard(shot, workspace.id, "main");
    await setAgent(shot, main.tab, "idle", "レビューの指摘を反映した");

    // 別のワークスペース。片方のBoardはタイルをズームしておく（サイドバーにズーム中の印が出る）
    const dotfiles = pickId(await niwa.ok(["workspace", "new"]), "workspace");
    await niwa.ok(["workspace", "rename", "--workspace", dotfiles, "dotfiles"]);
    const nix = await addBoard(shot, dotfiles, "nix");
    const zoomed = await shot.split(await shot.tileOf(nix.tab), "vertical");
    await niwa.ok(["tile", "zoom", "--tile", await shot.tileOf(zoomed)]);
    await addBoard(shot, dotfiles, "nvim");
    // workspace newが作った空のBoardは並びに要らない
    const extra = (await niwa.list()).workspaces
      .find((w) => w.id === dotfiles)!
      .boards.filter((b) => b.name === null);
    for (const b of extra) await niwa.ok(["board", "close", "--board", b.id]);

    await niwa.ok(["workspace", "switch", "--workspace", workspace.id]);
    await niwa.ok(["board", "switch", "--board", board.id]);
    await niwa.ok(["layout", "apply", "hero", "--replace-force", "--board", board.id]);
    await niwa.ok(["board", "rename", "--board", board.id, "api-refactor"]);
    await niwa.ok(["board", "phase", "set", "--board", board.id, "implement"]);

    const after = await niwa.list();
    const editor = findTab(after, "editor");
    const claude = findTab(after, "claude");
    const prompt = findTab(after, "prompt");
    await shot.waitFor(editor, "defineConfig({", 60_000);
    await shot.waitFor(claude, "auto mode on", 60_000);
    await shot.waitFor(prompt, "prompt.md", 60_000);
    // プロンプトを書きかけのところ。insertモードのまま撮る
    await niwa.ok(["tab", "send-keys", "--tab", prompt, "--", "i"]);
    await niwa.ok(["tab", "send-keys", "--tab", prompt, "--", "ヤハ、ウラ、"]);
    await shot.waitFor(prompt, "ヤハ、ウラ、");
    // nvim・Claude Codeが前に出ていてシェル統合がブランチを書き込めないタブ
    for (const tab of [editor, claude, prompt]) {
      await niwa.ok(["tab", "var", "set", "--tab", tab, "branch", "dev"]);
    }
    await niwa.ok(["tile", "focus", "--tile", await shot.tileOf(editor)]);
    // サイドバー・ブラウザタブの表示が落ち着くのを待つ
    await shot.sleep(4000);
  },
  // mise run docs:screenshotsがwebpへ変換する
  outputs: [{ path: "apps/website/public/screenshots/hero.png", background: true }],
};
