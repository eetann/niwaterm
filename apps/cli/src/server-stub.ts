// テスト用の偽のniwatermサーバー。CLIと同じフレームの制御チャネルでhelloに答え、`ipc.request`を
// Requestにして`fetch`へ渡す。`Bun.serve`と同じ形で呼べるので、HTTPの形で書いた応答をそのまま使える

import { CONTROL_CHANNEL, encodeFrame, FrameDecoder } from "../../../packages/protocol/src/frame";
import { parseControlMessage, PROTOCOL_VERSION } from "../../../packages/protocol/src/control";
import { encodeBase64, IPC_REQUEST, type IpcCallParams } from "../../../packages/protocol/src/ipc";

export interface ServerStubOptions {
  unix?: string;
  hostname?: string;
  port?: number;
  /** 渡すと、TCPブリッジと同じくhelloの認証にこのトークンを求める */
  token?: string;
  fetch(request: Request): Response | Promise<Response>;
}

export interface ServerStub {
  /** TCPで待ち受けたときの実ポート */
  port: number | undefined;
  stop(closeActiveConnections?: boolean): Promise<void>;
}

interface Conn {
  decoder: FrameDecoder;
  ready: boolean;
}

function toRequest(params: IpcCallParams): Request {
  const query = new URLSearchParams(params.query).toString();
  const url = `http://localhost${params.path}${query ? `?${query}` : ""}`;
  const hasBody = params.method !== "GET" && params.method !== "HEAD";
  return new Request(url, {
    method: params.method,
    headers: params.headers,
    body: hasBody ? params.body : undefined,
  });
}

async function toResult(res: Response) {
  const headers: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    headers[key] = value;
  });
  const type = res.headers.get("content-type") ?? "";
  if (type.startsWith("image/") || type === "application/octet-stream") {
    return {
      status: res.status,
      headers,
      bodyBase64: encodeBase64(new Uint8Array(await res.arrayBuffer())),
    };
  }
  return { status: res.status, headers, body: await res.text() };
}

export function serveServerStub(options: ServerStubOptions): ServerStub {
  type Socket = Bun.Socket<Conn>;
  const send = (socket: Socket, message: unknown) => {
    socket.write(encodeFrame(CONTROL_CHANNEL, new TextEncoder().encode(JSON.stringify(message))));
  };

  async function answer(socket: Socket, id: number, method: string, params: unknown) {
    if (method !== IPC_REQUEST) {
      send(socket, { type: "error", id, error: { message: `unknown method: ${method}` } });
      return;
    }
    try {
      const res = await options.fetch(toRequest(params as IpcCallParams));
      send(socket, { type: "result", id, result: await toResult(res) });
    } catch (err) {
      send(socket, { type: "error", id, error: { message: String(err) } });
    }
  }

  const handlers = {
    open(socket: Socket) {
      socket.data = { decoder: new FrameDecoder(), ready: false };
    },
    data(socket: Socket, chunk: Uint8Array) {
      for (const frame of socket.data.decoder.push(new Uint8Array(chunk))) {
        if (frame.channel !== CONTROL_CHANNEL) continue;
        const message = parseControlMessage(new TextDecoder().decode(frame.payload));
        if (!socket.data.ready) {
          if (
            options.token !== undefined &&
            (message?.type !== "hello" || message.auth?.token !== options.token)
          ) {
            send(socket, {
              type: "reject",
              reason: "auth",
              message: "the token in hello does not match",
              protocol: PROTOCOL_VERSION,
              vt: "stub",
              server: "stub",
            });
            socket.end();
            return;
          }
          socket.data.ready = message?.type === "hello";
          send(socket, {
            type: "welcome",
            protocol: PROTOCOL_VERSION,
            vt: "stub",
            server: "stub",
          });
          continue;
        }
        if (message?.type === "call") {
          void answer(socket, message.id, message.method, message.params);
        }
      }
    },
  };

  const listener =
    options.unix !== undefined
      ? Bun.listen<Conn>({ unix: options.unix, socket: handlers })
      : Bun.listen<Conn>({
          hostname: options.hostname ?? "127.0.0.1",
          port: options.port ?? 0,
          socket: handlers,
        });
  return {
    port: options.unix !== undefined ? undefined : (listener as Bun.TCPSocketListener<Conn>).port,
    async stop(closeActiveConnections) {
      listener.stop(closeActiveConnections);
    },
  };
}
