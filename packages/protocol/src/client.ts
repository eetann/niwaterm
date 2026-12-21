// クライアント側の接続。helloを送ってwelcomeを待ち、以降は制御チャネルの呼び出し（rpc.ts）を流す。
// ソケットとフレームの読み書きは使う側（GUIはRust拡張、CLIはBun）が持ち、制御チャネルのメッセージを
// 文字列で受け渡す`ControlPipe`として渡す

import {
  type Hello,
  type HelloAuth,
  parseControlMessage,
  PROTOCOL_VERSION,
  type Welcome,
} from "./control";
import { createRpc, type Handler } from "./rpc";

/** 制御チャネルのメッセージ（JSONの文字列）を送り受けする口 */
export interface ControlPipe {
  /** 次に届いたメッセージ。切れたらnull */
  next(): Promise<string | null>;
  send(text: string): void;
  close(): void;
}

export interface ClientOptions {
  /** ログに出すためのクライアントの名前 */
  client: string;
  /** 端末の複製に使うlibghostty-vtの版。複製を持たなければnull */
  vt: string | null;
  /** helloに載せる認証。接続元を確かめる待ち受けへ繋ぐときだけ渡す */
  auth?: HelloAuth;
  /** サーバーから呼ばれるもの */
  handlers?: Record<string, Handler>;
  /** サーバーからの知らせ */
  notify?(method: string, params: unknown): void;
  log(message: string): void;
}

export interface Client {
  welcome: Welcome;
  /** サーバーの`method`を呼び、答えを待つ */
  call(method: string, params?: unknown): Promise<unknown>;
  /** 切れたら決着する */
  closed: Promise<void>;
  close(): void;
}

/** サーバーが繋ぐのを断った */
export class ServerRejectedError extends Error {
  constructor(
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "ServerRejectedError";
  }
}

/** 接続は1本なので、rpc.tsの接続番号はこれだけを使う */
const CONN = 0;

export async function connectClient(pipe: ControlPipe, options: ClientOptions): Promise<Client> {
  const hello: Hello = {
    type: "hello",
    protocol: PROTOCOL_VERSION,
    vt: options.vt,
    client: options.client,
    ...(options.auth ? { auth: options.auth } : {}),
  };
  pipe.send(JSON.stringify(hello));
  const first = await pipe.next();
  const answer = first === null ? null : parseControlMessage(first);
  if (answer?.type === "reject") {
    pipe.close();
    throw new ServerRejectedError(answer.reason, answer.message);
  }
  if (answer?.type !== "welcome") {
    pipe.close();
    throw new Error(
      first === null ? "the server closed the connection" : "the server did not answer hello",
    );
  }

  const rpc = createRpc({
    handlers: options.handlers ?? {},
    send: (_conn, message) => pipe.send(JSON.stringify(message)),
    notify: (_conn, method, params) => options.notify?.(method, params),
    log: options.log,
  });

  async function receive(): Promise<void> {
    for (;;) {
      const text = await pipe.next();
      if (text === null) break;
      rpc.message(CONN, text);
    }
    rpc.disconnected(CONN);
  }

  return {
    welcome: answer,
    call: (method, params) => rpc.call(CONN, method, params ?? null),
    closed: receive(),
    close: () => pipe.close(),
  };
}
