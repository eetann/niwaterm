// クライアントモードで、GUIのソケットへ届いたCLI（niwa）の要求をサーバーの`ipc.request`へ中継する。
// モデルはサーバーにあるので、答えもサーバーのipc-handlerが組む（GUIにしか無い機能はサーバーからGUIへ回ってくる）

import type { IpcHandler } from "../../../packages/core/ipc-handler";
import {
  IPC_REQUEST,
  type IpcCallParams,
  type IpcCallResult,
  ipcCallBody,
} from "../../../packages/protocol/src/ipc";

/** サーバーの`method`を呼ぶ口（`Client.call`） */
export type ServerCall = (method: string, params: unknown) => Promise<unknown>;

function defined(record: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(record).filter((e): e is [string, string] => e[1] !== undefined),
  );
}

export function createIpcRelay(call: ServerCall): IpcHandler {
  return async (request) => {
    const params: IpcCallParams = {
      method: request.method,
      path: request.path,
      query: defined(request.query),
      headers: defined(request.headers),
      body: request.body,
    };
    // 答えの形はサーバー（apps/server/js/ipc.ts）が同じリポジトリで揃えているので、確かめずに読む
    const result = (await call(IPC_REQUEST, params)) as IpcCallResult;
    return { status: result.status, headers: result.headers, body: ipcCallBody(result) };
  };
}
