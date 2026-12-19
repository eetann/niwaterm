// CLI（niwa）からのリクエストを、Rust拡張のIpcServerで受けてpackages/core/ipc-handler.tsへ渡す。
// ソケットとHTTPの読み書きはRust側が持ち、ここは1リクエストずつハンドラーの答えを返すだけ。

import { IpcServer } from "niwaterm-native";
import type { IpcHandler, IpcRequest } from "../../../packages/core/ipc-handler";

export interface ServeIpcOptions {
  socketPath: string;
  /** WSLから繋ぐためのTCPブリッジも立てる（Windowsだけ） */
  bridge: boolean;
  handler: IpcHandler;
  log(message: string): void;
}

export interface IpcServing {
  close(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringRecord(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((e): e is [string, string] => typeof e[1] === "string"),
  );
}

/** `IpcServer.next`の答えを読む。閉じたらnull */
function toRequest(value: unknown): { id: number; request: IpcRequest } | null {
  if (!isRecord(value) || typeof value["id"] !== "number") return null;
  return {
    id: value["id"],
    request: {
      method: String(value["method"]),
      path: String(value["path"]),
      query: stringRecord(value["query"]),
      headers: stringRecord(value["headers"]),
      body: typeof value["body"] === "string" ? value["body"] : "",
    },
  };
}

export function serveIpc(options: ServeIpcOptions): IpcServing {
  const server = new IpcServer(options.socketPath, options.bridge);
  for (const message of server.messages()) options.log(message);
  let closed = false;

  async function answer(id: number, request: IpcRequest): Promise<void> {
    try {
      const res = await options.handler(request);
      if (closed) return;
      if (typeof res.body === "string") server.respond(id, res.status, res.headers, res.body);
      else server.respondBytes(id, res.status, res.headers, res.body);
    } catch (err) {
      options.log(`ipc request failed: ${String(err)}`);
      if (!closed) {
        server.respond(
          id,
          500,
          { "content-type": "text/plain; charset=UTF-8" },
          "Internal Server Error",
        );
      }
    }
  }

  async function loop(): Promise<void> {
    while (!closed) {
      const next = toRequest(await server.next());
      if (next === null) break;
      // 待たせるリクエスト（popup open --wait）の間も、ほかのリクエストへ答え続ける
      void answer(next.id, next.request);
    }
  }
  void loop();

  return {
    close() {
      if (closed) return;
      closed = true;
      server.close();
    },
  };
}
