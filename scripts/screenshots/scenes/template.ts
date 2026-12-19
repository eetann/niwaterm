// コマンドテンプレートの入力欄を開いた画面。

import { js } from "../../../e2e/harness/app";
import { baseConfig, type Scene } from "../shot";
import { buildMain } from "./main";

export const template: Scene = {
  name: "template",
  width: 1480,
  height: 900,
  config: (ctx) =>
    baseConfig(ctx, {
      commandTemplates: [
        {
          id: "worktree-from-remote",
          name: "リモートのブランチからワークツリーを作る",
          description:
            "リモートのブランチを選んでワークツリーを作る（一覧は最後にfetchした時点のもの）",
          command:
            "niwa worktree new --open board-switch -w review --layout {{layout}} --trust {{branch}}",
          fields: {
            layout: {
              label: "レイアウト",
              options: [
                {
                  label: "work-dev",
                  value: "work-dev",
                  description: "エディタ・シェル・エージェント",
                },
                { label: "review", value: "review", description: "差分とエージェント" },
              ],
              default: "work-dev",
            },
            branch: {
              label: "リモートのブランチ",
              focus: true,
              options: ["origin/dev", "origin/main", "origin/feat/board-phase"],
              default: "origin/dev",
            },
          },
        },
      ],
      // CLIからはテンプレートを開けないので、タブで鳴らしたベルを合図に開く
      keybindings: js(`(niwa) => {
        niwa.on("bell", () => niwa.commandTemplate.open("worktree-from-remote"));
      }`),
    }),
  setup: async (shot) => {
    const { terminal } = await buildMain(shot);
    await shot.type(terminal, "clear && printf '\\a'");
    await shot.sleep(1500);
  },
  outputs: [
    {
      path: "apps/website/public/screenshots/template.png",
      crop: { x: 377, y: 230, width: 726, height: 430 },
    },
  ],
};
