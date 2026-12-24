import { define } from "gunshi";
import { failAndExit } from "../../../cli-error";
import { callServerMethod, resolveIpcEndpoint } from "../../../ipc-client";
import { formatAutostartStatus } from "../../../server-control";
import {
  type AutostartStatus,
  SERVER_AUTOSTART_SHOW,
} from "../../../../../../packages/protocol/src/autostart";

export default define({
  name: "show",
  description: "ログインしたときにサーバーを起動するよう登録してあるかを表示",
  args: {
    json: {
      type: "boolean",
      description: "JSON形式で出力する",
    },
  },
  run: async (ctx) => {
    const result = await callServerMethod(resolveIpcEndpoint(), SERVER_AUTOSTART_SHOW);
    if (!result.ok) failAndExit(`server autostart showに失敗しました: ${result.error}`);
    const status = result.result as AutostartStatus;
    if (ctx.values.json) {
      console.log(JSON.stringify(status, null, 2));
      return;
    }
    for (const line of formatAutostartStatus(status)) console.log(line);
  },
});
