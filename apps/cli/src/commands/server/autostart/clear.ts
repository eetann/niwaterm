import { define } from "gunshi";
import { failAndExit } from "../../../cli-error";
import { callServerMethod, resolveIpcEndpoint } from "../../../ipc-client";
import { SERVER_AUTOSTART_SET } from "../../../../../../packages/protocol/src/autostart";

export default define({
  name: "clear",
  description: "ログインしたときにサーバーを起動する登録を外す（動いているサーバーは止めない）",
  run: async () => {
    const result = await callServerMethod(resolveIpcEndpoint(), SERVER_AUTOSTART_SET, {
      enabled: false,
    });
    if (!result.ok) failAndExit(`server autostart clearに失敗しました: ${result.error}`);
    console.log("cleared");
  },
});
