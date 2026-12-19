// 制御チャネルの呼び出し。相手からの呼び出し（call）を名前ごとのハンドラーへ振り分けてresult/errorで答え、
// こちらから呼んだものの答えを待つ。サーバー（接続ごとに`conn`で分ける）とクライアント（接続は1本）の両方が使う。
// サーバーからクライアントへも呼ぶ（GUIにしか無い機能を頼むとき）ので、どちらの向きも同じ作りで扱う

import { type CallError, type ControlMessage, parseControlMessage, type Result } from "./control";

export interface CallContext {
  /** 呼び出してきた接続 */
  conn: number;
}

export type Handler = (params: unknown, context: CallContext) => unknown;

export interface RpcOptions {
  handlers: Record<string, Handler>;
  send(conn: number, message: ControlMessage): void;
  /** 相手からの知らせ（notify）。省略すると、届いたらログへ出す */
  notify?(conn: number, method: string, params: unknown): void;
  log(message: string): void;
}

/** 答えを待っている間に、呼んだ接続が切れた */
export class ConnectionClosedError extends Error {
  constructor(conn: number) {
    super(`connection ${conn} closed before answering`);
    this.name = "ConnectionClosedError";
  }
}

/** 呼んだ相手が`error`で答えた */
export class RemoteCallError extends Error {
  constructor(method: string, message: string) {
    super(`${method}: ${message}`);
    this.name = "RemoteCallError";
  }
}

export interface Rpc {
  message(conn: number, text: string): void;
  /** 接続`conn`の`method`を呼び、答えを待つ */
  call(conn: number, method: string, params: unknown): Promise<unknown>;
  /** 接続が切れた。その接続の答えを待っている呼び出しを失敗させる */
  disconnected(conn: number): void;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface Pending {
  conn: number;
  method: string;
  resolve(value: unknown): void;
  reject(err: Error): void;
}

export function createRpc(options: RpcOptions): Rpc {
  /** こちらから呼んで、答えを待っているもの。番号はこちらが振る */
  const pending = new Map<number, Pending>();
  let nextId = 0;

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

  function settle(conn: number, message: Result | CallError): void {
    const waiting = pending.get(message.id);
    // 別の接続が同じ番号で答えても、呼んだ相手の答えとしては受け取らない
    if (waiting === undefined || waiting.conn !== conn) {
      options.log(`connection ${conn}: ${message.type} for unknown call ${message.id}`);
      return;
    }
    pending.delete(message.id);
    if (message.type === "result") waiting.resolve(message.result);
    else waiting.reject(new RemoteCallError(waiting.method, message.error.message));
  }

  return {
    message(conn, text) {
      const message = parseControlMessage(text);
      if (message === null) {
        options.log(`connection ${conn}: malformed control message`);
        return;
      }
      if (message.type === "result" || message.type === "error") {
        settle(conn, message);
        return;
      }
      if (message.type === "notify" && options.notify) {
        options.notify(conn, message.method, message.params);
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
    call(conn, method, params) {
      nextId += 1;
      const id = nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, { conn, method, resolve, reject });
        options.send(conn, { type: "call", id, method, params: params ?? null });
      });
    },
    disconnected(conn) {
      for (const [id, waiting] of pending) {
        if (waiting.conn !== conn) continue;
        pending.delete(id);
        waiting.reject(new ConnectionClosedError(conn));
      }
    },
  };
}
