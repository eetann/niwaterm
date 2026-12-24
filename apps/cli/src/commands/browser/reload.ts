import { define } from "gunshi";
import { failAndExit } from "../../cli-error";
import { browserReload, resolveIpcEndpoint } from "../../ipc-client";

export default define({
  name: "reload",
  description: "指定したブラウザタブを再読み込みする（--hardでキャッシュを使わずに読み直す）",
  args: {
    tab: {
      type: "string",
      short: "t",
      required: true,
      description: "対象のtabId（niwaterm listで確認）",
    },
    hard: {
      type: "boolean",
      description:
        "スーパーリロードする。Service Workerの登録とCache Storageを消し、ページと読み込んだファイルをキャッシュを使わずに取り直す",
    },
  },
  run: async (ctx) => {
    const result = await browserReload(
      resolveIpcEndpoint(),
      ctx.values.tab,
      ctx.values.hard === true,
    );
    if (!result.ok) {
      failAndExit(`browser reloadに失敗しました: ${result.error}`);
    }
  },
});
