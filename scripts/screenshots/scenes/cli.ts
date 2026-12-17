// CLIで構成を確かめ、分割した先へコマンドを送る画面。

import { baseConfig, type Scene } from "../shot";
import { addBoard } from "./main";

export const cli: Scene = {
  name: "cli",
  width: 1320,
  height: 800,
  config: (ctx) => baseConfig(ctx),
  setup: async (shot) => {
    const niwa = shot.app.niwa;
    const tree = await niwa.list();
    const workspace = tree.workspaces[0]!;
    await niwa.ok(["workspace", "rename", "--workspace", workspace.id, "dev"]);
    await niwa.ok(["board", "rename", "--board", workspace.boards[0]!.id, "api-refactor"]);
    const tab = await shot.firstTab();
    await shot.waitForPrompt(tab);
    await addBoard(shot, workspace.id, "docs-site");
    await addBoard(shot, workspace.id, "main");
    await niwa.ok(["board", "switch", "--board", workspace.boards[0]!.id]);

    // タブの中のniwaは、注入された接続先（NIWATERM_BRIDGE_PORT）でこのインスタンスへ繋がる。
    // 無いと既定のインスタンス（常用中のdaily）へ繋がってしまうので、シェルごと閉じて止める
    await shot.type(
      tab,
      `[ -n "$NIWATERM_BRIDGE_PORT" ] || exit; alias niwa='bun ${shot.wsl.cwd}/packages/cli/src/index.ts'; clear`,
    );
    await shot.waitForPrompt(tab);
    await shot.type(tab, "niwa list");
    await shot.waitFor(tab, /board-\d+ "main"/);
    await shot.waitForPrompt(tab);
    await shot.type(tab, "niwa tile split --orientation vertical");
    await shot.waitFor(tab, /tile: tile-\d+, tab: tab-\d+/);
    await shot.waitForPrompt(tab);
    const created = [...(await niwa.capture(tab)).matchAll(/tile: tile-\d+, tab: (tab-\d+)/g)].at(
      -1,
    )![1]!;
    await shot.waitForPrompt(created);
    await shot.type(
      tab,
      `niwa tab send-keys --tab ${created} 'bun test packages/cli/src/commands/list.test.ts' Enter`,
    );
    await shot.waitFor(created, /Ran \d+ tests?/, 60_000);
    await shot.waitForPrompt(tab);
  },
  outputs: [{ path: "website/public/screenshots/cli.png" }],
};
