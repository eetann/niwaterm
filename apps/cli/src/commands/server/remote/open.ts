import { define } from "gunshi";
import { failAndExit } from "../../../cli-error";
import { callServerMethod, resolveIpcEndpoint } from "../../../ipc-client";
import { formatRemoteStatus } from "../../../remote-control";
import {
  type RemoteOpenParams,
  type RemoteStatus,
  SERVER_REMOTE_OPEN,
} from "../../../../../../packages/protocol/src/remote";

export default define({
  name: "open",
  description:
    "このPCのTailscaleのアドレスで待ち受け、同じTailscaleアカウントのデバイスから繋げるようにする。閉じるまでサーバーを起動し直しても開いたまま",
  args: {
    port: {
      type: "number",
      description:
        "待ち受けるポート。省くと前に開いた番号か既定の番号（塞がっていれば空いている番号）",
    },
    json: {
      type: "boolean",
      description: "JSON形式で出力する",
    },
  },
  run: async (ctx) => {
    const { port } = ctx.values;
    if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      failAndExit("server remote openに失敗しました: --portは1〜65535の整数で指定してください");
    }
    const params: RemoteOpenParams = port === undefined ? {} : { port };
    const result = await callServerMethod(resolveIpcEndpoint(), SERVER_REMOTE_OPEN, params);
    if (!result.ok) failAndExit(`server remote openに失敗しました: ${result.error}`);
    const status = result.result as RemoteStatus;
    if (ctx.values.json) {
      console.log(JSON.stringify(status, null, 2));
      return;
    }
    for (const line of formatRemoteStatus(status)) console.log(line);
  },
});
