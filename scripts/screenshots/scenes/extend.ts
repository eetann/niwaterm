// Claude Codeのタブの取っ手から、打ったプロンプトの目次を開いた画面（ホバーボタン）。

import { js } from "../../../e2e/harness/app";
import { baseConfig, type Scene } from "../shot";

export const extend: Scene = {
  name: "extend",
  width: 1030,
  height: 640,
  prelude: 'import { claudePromptJump } from "@niwaterm/config";',
  // 目次はClaude Codeのtranscriptを読むniwa CLIの代わりに、固定の一覧を返すスクリプトから作る
  config: (ctx) =>
    baseConfig(ctx, {
      hoverButtons: js(
        `[claudePromptJump({ position: "bottom-right", cli: "bash ${ctx.wsl.cwd}/scripts/screenshots/fixtures/fake-niwa.sh" })]`,
      ),
    }),
  setup: async (shot) => {
    const niwa = shot.app.niwa;
    const tab = await shot.firstTab();
    await shot.waitForPrompt(tab);
    await niwa.ok(["tab", "var", "set", "--tab", tab, "agent", "claude-code"]);
    await niwa.ok(["tab", "var", "set", "--tab", tab, "agent_transcript", "/dev/null"]);
    await shot.type(tab, `clear && bash ${shot.fixture("fake-claude.sh")} work`);
    await shot.waitFor(tab, "auto mode on");
    await niwa.ok(["tab", "hover", "reveal", "--tab", tab, "--position", "bottom-right"]);
    await shot.sleep(1000);
  },
  outputs: [
    {
      path: "apps/website/public/screenshots/extend.png",
      crop: { x: 214, y: 120, width: 812, height: 493 },
    },
  ],
};
