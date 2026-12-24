import { define } from "gunshi";
import { failAndExit } from "../../../cli-error";
import { callServerMethod, resolveIpcEndpoint } from "../../../ipc-client";
import { formatAutostartStatus } from "../../../server-control";
import {
  type AutostartStatus,
  SERVER_AUTOSTART_SET,
} from "../../../../../../packages/protocol/src/autostart";

export default define({
  name: "set",
  description:
    "ログインしたときに、今動いているサーバーと同じ設定でサーバーを起動するよう登録する（Windowsはスタートアップ、macOSはLaunchAgent）",
  run: async () => {
    const result = await callServerMethod(resolveIpcEndpoint(), SERVER_AUTOSTART_SET, {
      enabled: true,
    });
    if (!result.ok) failAndExit(`server autostart setに失敗しました: ${result.error}`);
    for (const line of formatAutostartStatus(result.result as AutostartStatus)) console.log(line);
  },
});
