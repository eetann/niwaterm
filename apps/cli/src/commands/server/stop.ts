import { define } from "gunshi";
import { failAndExit } from "../../cli-error";
import { callServerMethod, resolveIpcEndpoint } from "../../ipc-client";
import { waitFor } from "../../server-control";
import {
  SERVER_SHUTDOWN,
  SERVER_STATUS,
  type ServerStatus,
} from "../../../../../packages/protocol/src/lifecycle";

/** 止まり終えるまで待つ上限。端末のシェルが終わるのを猶予（3秒）まで待ってから止まる */
const STOP_TIMEOUT_MS = 15_000;

export default define({
  name: "stop",
  description:
    "状態を保存してサーバーを止める。タブのプロセスも終わり、開いているniwatermのウィンドウも閉じる",
  run: async () => {
    const endpoint = resolveIpcEndpoint();
    const status = await callServerMethod(endpoint, SERVER_STATUS);
    if (!status.ok) {
      if (status.unreachable) {
        console.log("server is not running");
        return;
      }
      failAndExit(`server stopに失敗しました: ${status.error}`);
    }
    const { pid } = status.result as ServerStatus;
    const result = await callServerMethod(endpoint, SERVER_SHUTDOWN);
    if (!result.ok) failAndExit(`server stopに失敗しました: ${result.error}`);
    const stopped = await waitFor(async () => {
      const r = await callServerMethod(endpoint, SERVER_STATUS);
      return !r.ok && r.unreachable;
    }, STOP_TIMEOUT_MS);
    if (!stopped) {
      failAndExit(
        `server stopに失敗しました: ${STOP_TIMEOUT_MS / 1000}秒待ってもサーバー（pid ${pid}）が止まりませんでした。niwa server killで強制終了できます`,
      );
    }
    console.log(`stopped (pid ${pid})`);
  },
});
