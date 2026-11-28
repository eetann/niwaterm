import { define } from "gunshi";
import { failAndExit } from "../../../cli-error";
import { resolveIpcEndpoint, setTabAutoZoom } from "../../../ipc-client";
import { createTargetResolver } from "../../../resolve-target";

export default define({
  name: "clear",
  description: "フォーカス時の自動ズームをやめる",
  args: {
    tab: {
      type: "string",
      short: "t",
      description:
        "対象のtabId（niwaterm listで確認）。省略時はこのコマンドを実行しているタブ（niwaterm外からならフォーカス中タイルのアクティブタブ）",
    },
  },
  run: async (ctx) => {
    const endpoint = resolveIpcEndpoint();
    const target = createTargetResolver(endpoint, "tab auto-zoom clear", { tabId: ctx.values.tab });
    const tabId = await target.tabId();
    const result = await setTabAutoZoom(endpoint, tabId, false);
    if (!result.ok) {
      failAndExit(`tab auto-zoom clearに失敗しました: ${result.error}`);
    }
    console.log(`tab: ${tabId}\tauto-zoom: off`);
  },
});
