// サーバー（apps/server、ADR 0011）への1回分の接続。GUIと同じくフレームで繋いでhelloを送り、
// 制御チャネルの`ipc.request`でCLIの要求を1つ投げて答えを待つ。要求・答えの中身はHTTPの形のまま運ぶので
// （packages/protocol/src/ipc.ts）、ipc-client.tsの呼び出し側はResponseとして読める

import { connectClient, type ControlPipe } from "../../../packages/protocol/src/client";
import { CONTROL_CHANNEL, encodeFrame, FrameDecoder } from "../../../packages/protocol/src/frame";
import {
  IPC_REQUEST,
  type IpcCallParams,
  type IpcCallResult,
  ipcCallBody,
} from "../../../packages/protocol/src/ipc";

export type ServerAddress =
  | { unix: string }
  /** WSL向けのTCPブリッジ。`token`はhelloの認証に載せる */
  | { hostname: string; port: number; token?: string };

/** サーバーへ繋げなかった（居ない・ソケットが古い・接続を拒まれた） */
export class ServerUnreachableError extends Error {
  constructor(readonly cause: unknown) {
    super(`cannot connect to the niwaterm server: ${String(cause)}`);
    this.name = "ServerUnreachableError";
  }
}

/** 待つ上限までに答えが無かった */
export class ServerTimeoutError extends Error {
  constructor(ms: number) {
    super(`the niwaterm server did not answer within ${ms}ms`);
    this.name = "TimeoutError";
  }
}

/** 制御チャネルのメッセージを、Bunのソケットの上のフレームで送り受けする */
async function openPipe(address: ServerAddress): Promise<ControlPipe> {
  const decoder = new FrameDecoder();
  const received: string[] = [];
  const waiting: ((text: string | null) => void)[] = [];
  let closed = false;
  /** ソケットへ書き切れなかった分。drainで続きを書く */
  let pending = new Uint8Array(0);
  const textDecoder = new TextDecoder();

  function deliver(text: string | null): void {
    const next = waiting.shift();
    if (next) next(text);
    else if (text !== null) received.push(text);
  }

  function finish(): void {
    if (closed) return;
    closed = true;
    for (const next of waiting.splice(0)) next(null);
  }

  const handlers = {
    data(_socket: unknown, chunk: Uint8Array) {
      let frames;
      try {
        frames = decoder.push(new Uint8Array(chunk));
      } catch {
        // フレームの境目が分からなくなったので、これ以上は読めない
        socket.end();
        finish();
        return;
      }
      for (const frame of frames) {
        if (frame.channel === CONTROL_CHANNEL) deliver(textDecoder.decode(frame.payload));
      }
    },
    drain() {
      flush();
    },
    close() {
      finish();
    },
    error() {
      finish();
    },
  };

  let socket: Awaited<ReturnType<typeof Bun.connect>>;
  try {
    socket =
      "unix" in address
        ? await Bun.connect({ unix: address.unix, socket: handlers })
        : await Bun.connect({ hostname: address.hostname, port: address.port, socket: handlers });
  } catch (err) {
    throw new ServerUnreachableError(err);
  }

  function flush(): void {
    if (pending.length === 0 || closed) return;
    const written = socket.write(pending);
    pending = pending.slice(Math.max(written, 0));
  }

  return {
    next() {
      const text = received.shift();
      if (text !== undefined) return Promise.resolve(text);
      if (closed) return Promise.resolve(null);
      return new Promise((resolve) => waiting.push(resolve));
    },
    send(text) {
      const frame = encodeFrame(CONTROL_CHANNEL, new TextEncoder().encode(text));
      const joined = new Uint8Array(pending.length + frame.length);
      joined.set(pending);
      joined.set(frame, pending.length);
      pending = joined;
      flush();
    },
    close() {
      socket.end();
      finish();
    },
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number | null, onTimeout: () => void): Promise<T> {
  if (ms === null) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(new ServerTimeoutError(ms));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * サーバーへ繋ぎ、制御チャネルの`method`を1つ呼んで答えを返す。`timeoutMs`がnullなら上限無く待つ
 * （`popup open --wait`のように、利用者の操作が終わるまで答えないもの）
 */
export async function callServer(
  address: ServerAddress,
  method: string,
  params: unknown,
  timeoutMs: number | null,
): Promise<unknown> {
  let pipe: ControlPipe | null = null;
  const run = async () => {
    pipe = await openPipe(address);
    const client = await connectClient(pipe, {
      client: "niwa",
      vt: null,
      ...("token" in address && address.token
        ? { auth: { type: "token", token: address.token } as const }
        : {}),
      log: () => {},
    });
    try {
      return await client.call(method, params);
    } finally {
      client.close();
    }
  };
  return withTimeout(run(), timeoutMs, () => {
    // 待つのをやめたら、答えを待っている接続も閉じてプロセスが終われるようにする
    (pipe as ControlPipe | null)?.close();
  });
}

/** `ipc.request`を1つ投げて、答えをResponseにして返す */
export async function requestServer(
  address: ServerAddress,
  params: IpcCallParams,
  timeoutMs: number | null,
): Promise<Response> {
  const result = (await callServer(address, IPC_REQUEST, params, timeoutMs)) as IpcCallResult;
  return new Response(ipcCallBody(result), { status: result.status, headers: result.headers });
}
