// 左でドキュメントのページをnvimで開き、右のブラウザタブで公開中のドキュメントサイトを表示する画面。

import { baseConfig, type Scene } from "../shot";

export const browser: Scene = {
  name: "browser",
  width: 1320,
  height: 800,
  config: (ctx) => baseConfig(ctx),
  setup: async (shot) => {
    const niwa = shot.app.niwa;
    const workspace = (await niwa.list()).workspaces[0]!;
    await niwa.ok(["workspace", "rename", "--workspace", workspace.id, "dev"]);
    await niwa.ok(["board", "rename", "--board", workspace.boards[0]!.id, "docs-site"]);
    const editor = await shot.firstTab();
    await shot.waitForPrompt(editor);
    const shell = await shot.split(await shot.tileOf(editor), "vertical");
    const tile = await shot.tileOf(shell);
    await niwa.ok(["tab", "new", "--tile", tile, "--url", "https://eetann.github.io/niwaterm/"]);
    await niwa.ok(["tab", "close", "--tab", shell]);
    await shot.type(
      editor,
      `(cd apps/website/src/content/docs && nvim -c 'lua vim.diagnostic.enable(false)' index.mdx)`,
    );
    await shot.waitFor(editor, "template: splash");
    await niwa.ok(["tile", "focus", "--tile", await shot.tileOf(editor)]);
    // ページの読み込みとWebフォントの表示を待つ
    await shot.sleep(6000);
  },
  outputs: [{ path: "apps/website/public/screenshots/browser.png" }],
};
