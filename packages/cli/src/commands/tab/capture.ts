import { define } from "gunshi";
import { failAndExit } from "../../cli-error";
import { captureTab, resolveIpcEndpoint } from "../../ipc-client";
import { createTargetResolver } from "../../resolve-target";

export default define({
  name: "capture",
  description: "指定したタブの画面内容をテキストで取得する（tmux capture-pane相当）",
  args: {
    tab: {
      type: "string",
      short: "t",
      description:
        "対象のtabId（niwaterm listで確認）。省略時はこのコマンドを実行しているタブ（niwatermの外から実行した場合はフォーカス中タイルのアクティブタブ）",
    },
    lines: {
      type: "number",
      short: "n",
      description:
        "画面の最下行から遡ってこの行数を取る（スクロールバックを含む）。省略時は見えている範囲だけ",
    },
    scrollback: {
      type: "boolean",
      short: "S",
      description: "スクロールバックの先頭から画面の最下行までをすべて取る",
    },
  },
  run: async (ctx) => {
    const { lines, scrollback } = ctx.values;
    if (lines !== undefined && scrollback) {
      failAndExit("tab captureに失敗しました: --linesと--scrollbackは同時に指定できません");
    }
    if (lines !== undefined && (!Number.isInteger(lines) || lines < 1)) {
      failAndExit("tab captureに失敗しました: --linesには1以上の整数を指定してください");
    }
    const endpoint = resolveIpcEndpoint();
    const target = createTargetResolver(endpoint, "tab capture", { tabId: ctx.values.tab });
    const result = await captureTab(endpoint, await target.tabId(), scrollback ? "all" : lines);
    if (!result.ok) {
      failAndExit(`tab captureに失敗しました: ${result.error}`);
    }
    // スクロールバックを含めると64KBを超えうるため、パイプで切れないprocess.stdout.writeで書く
    // （docs/known-issues/bun-cli-stdout-breaks-over-pipe-for-large-output.md）
    process.stdout.write(`${result.text}\n`);
  },
});
