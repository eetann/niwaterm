import { define } from "gunshi";
import { failAndExit } from "../../../cli-error";
import { callServerMethod, resolveIpcEndpoint } from "../../../ipc-client";
import { SERVER_REMOTE_CLOSE } from "../../../../../../packages/protocol/src/remote";

export default define({
  name: "close",
  description: "tailnetでの待ち受けをやめ、別のPC・スマホから繋いでいる接続も切る",
  run: async () => {
    const result = await callServerMethod(resolveIpcEndpoint(), SERVER_REMOTE_CLOSE);
    if (!result.ok) failAndExit(`server remote closeに失敗しました: ${result.error}`);
    console.log("closed");
  },
});
