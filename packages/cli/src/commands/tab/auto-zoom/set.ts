import { define } from "gunshi";
import { failAndExit } from "../../../cli-error";
import { resolveIpcEndpoint, setTabAutoZoom } from "../../../ipc-client";
import { createTargetResolver } from "../../../resolve-target";

export default define({
  name: "set",
  description:
    "フォーカスしている間だけタイルをズームするタブにする（別のタブ・タイルへ移ると解除する）",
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
    const target = createTargetResolver(endpoint, "tab auto-zoom set", { tabId: ctx.values.tab });
    const tabId = await target.tabId();
    const result = await setTabAutoZoom(endpoint, tabId, true);
    if (!result.ok) {
      failAndExit(`tab auto-zoom setに失敗しました: ${result.error}`);
    }
    console.log(`tab: ${tabId}\tauto-zoom: on`);
  },
});
