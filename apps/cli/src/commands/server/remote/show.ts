import { define } from "gunshi";
import { failAndExit } from "../../../cli-error";
import { callServerMethod, resolveIpcEndpoint } from "../../../ipc-client";
import { formatRemoteStatus } from "../../../remote-control";
import {
  type RemoteStatus,
  SERVER_REMOTE_SHOW,
} from "../../../../../../packages/protocol/src/remote";

export default define({
  name: "show",
  description: "tailnetで待ち受けているか、待ち受けているアドレスとポートを表示",
  args: {
    json: {
      type: "boolean",
      description: "JSON形式で出力する",
    },
  },
  run: async (ctx) => {
    const result = await callServerMethod(resolveIpcEndpoint(), SERVER_REMOTE_SHOW);
    if (!result.ok) failAndExit(`server remote showに失敗しました: ${result.error}`);
    const status = result.result as RemoteStatus;
    if (ctx.values.json) {
      console.log(JSON.stringify(status, null, 2));
      return;
    }
    for (const line of formatRemoteStatus(status)) console.log(line);
  },
});
