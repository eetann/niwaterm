import { define } from "gunshi";
import { failAndExit } from "../../cli-error";
import { captureUrl } from "../../capture-url";
import { browserScreenshot, resolveIpcEndpoint } from "../../ipc-client";

export default define({
  name: "screenshot",
  description:
    "指定したブラウザタブの現在URLをheadlessで開き直してスクリーンショットをPNGファイルに保存する",
  args: {
    tab: {
      type: "string",
      short: "t",
      required: true,
      description: "対象のtabId（niwaterm listで確認）",
    },
    out: {
      type: "string",
      short: "o",
      required: true,
      description: "保存先PNGファイルパス",
    },
  },
  run: async (ctx) => {
    const result = await browserScreenshot(resolveIpcEndpoint(), ctx.values.tab);
    let data: Uint8Array | Blob;
    if (result.ok) {
      data = result.data;
    } else if (result.captureUrl !== undefined) {
      const captured = await captureUrl(result.captureUrl);
      if (!captured.ok) failAndExit(`browser screenshotに失敗しました: ${captured.error}`);
      data = captured.data;
    } else {
      failAndExit(`browser screenshotに失敗しました: ${result.error}`);
    }
    await Bun.write(ctx.values.out, data);
    console.log(`saved: ${ctx.values.out}`);
  },
});
