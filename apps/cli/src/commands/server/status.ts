import { define } from "gunshi";
import { failAndExit } from "../../cli-error";
import { callServerMethod, resolveIpcEndpoint } from "../../ipc-client";
import { formatServerStatus } from "../../server-control";
import { SERVER_STATUS, type ServerStatus } from "../../../../../packages/protocol/src/lifecycle";

export default define({
  name: "status",
  description:
    "サーバーが動いているかと、繋いでいるクライアント・端末の数を表示（動いていなければ終了コード1）",
  args: {
    json: {
      type: "boolean",
      description: "JSON形式で出力する",
    },
  },
  run: async (ctx) => {
    const result = await callServerMethod(resolveIpcEndpoint(), SERVER_STATUS);
    if (!result.ok) {
      failAndExit(
        result.unreachable
          ? `server statusに失敗しました: サーバーは動いていません（${result.error}）`
          : `server statusに失敗しました: ${result.error}`,
      );
    }
    const status = result.result as ServerStatus;
    if (ctx.values.json) {
      console.log(JSON.stringify(status, null, 2));
      return;
    }
    for (const line of formatServerStatus(status, Date.now())) console.log(line);
  },
});
