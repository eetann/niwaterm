// 制御チャネルの呼び出し（call）を、名前ごとのハンドラーへ振り分けてresult/errorで答える

import {
  type CallError,
  type ControlMessage,
  parseControlMessage,
  type Result,
} from "../../../packages/protocol/src/control";

export interface CallContext {
  /** 呼び出してきた接続 */
  conn: number;
}

export type Handler = (params: unknown, context: CallContext) => unknown;

export interface RpcOptions {
  handlers: Record<string, Handler>;
  send(conn: number, message: ControlMessage): void;
  log(message: string): void;
}

export interface Rpc {
  message(conn: number, text: string): void;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function createRpc(options: RpcOptions): Rpc {
  async function answer(conn: number, id: number, handler: Handler, params: unknown) {
    try {
      const result = await handler(params, { conn });
      // JSONに載らないundefinedはnullにして、resultのキーを落とさない
      const message: Result = { type: "result", id, result: result ?? null };
      options.send(conn, message);
    } catch (err) {
      const message: CallError = { type: "error", id, error: { message: errorMessage(err) } };
      options.send(conn, message);
    }
  }

  return {
    message(conn, text) {
      const message = parseControlMessage(text);
      if (message === null) {
        options.log(`connection ${conn}: malformed control message`);
        return;
      }
      if (message.type !== "call") {
        options.log(`connection ${conn}: unexpected ${message.type}`);
        return;
      }
      const handler = Object.hasOwn(options.handlers, message.method)
        ? options.handlers[message.method]
        : undefined;
      if (handler === undefined) {
        options.send(conn, {
          type: "error",
          id: message.id,
          error: { message: `unknown method: ${message.method}` },
        });
        return;
      }
      void answer(conn, message.id, handler, message.params);
    },
  };
}
