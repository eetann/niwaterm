// GUIが繋ぐサーバーを決め、動いていなければ起動して繋ぐ。サーバーはGUIを閉じても残せるので、
// 起動するたびにまず既に動いているサーバーへ繋いでみる。アプリを更新する前のサーバーが残っていたら
// （版が違って繋げない・起動するはずの実行ファイルと違う）、状態を保存させて止め、新しいサーバーを起動する

import { ServerRejectedError } from "../../../packages/protocol/src/client";

/** 起動したサーバーが待ち受けを始めるまで待つ上限 */
const START_TIMEOUT_MS = 20_000;
const RETRY_INTERVAL_MS = 100;

/** 繋いだサーバーが、このGUIが起動するはずの実行ファイルと違う（アプリを更新する前のもの） */
export class OutdatedServerError extends Error {
  constructor(readonly server: string) {
    super(`the running server (${server}) differs from this app's server`);
    this.name = "OutdatedServerError";
  }
}

/**
 * helloへの答えのサーバーの版（`<版>+<実行ファイルの値>`）が、起動するはずの実行ファイルの値`expected`と違うか。
 * 起動するはずの実行ファイルが見つからなければ（nullなら）比べない
 */
export function isServerOutdated(welcomeServer: string, expected: string | null): boolean {
  if (expected === null) return false;
  const plus = welcomeServer.indexOf("+");
  return plus < 0 || welcomeServer.slice(plus + 1) !== expected;
}

/** 入れ替えるべき古いサーバーだったために繋げなかったか */
export function isOutdatedServer(err: unknown): boolean {
  if (err instanceof OutdatedServerError) return true;
  return err instanceof ServerRejectedError && (err.reason === "protocol" || err.reason === "vt");
}

export interface ServerLaunchHost<T> {
  /** 環境変数で指定されたソケット。指定されたサーバーは起動も入れ替えもしない */
  specifiedSocket(): string | null;
  defaultSocket(): string;
  launch(socket: string): void;
  connect(socket: string): Promise<T>;
  /** 古いサーバーを止め、止まり終えるまで待つ */
  stopOutdated(socket: string): Promise<void>;
  now(): number;
  sleep(ms: number): Promise<void>;
  log(message: string): void;
}

export interface Connected<T> {
  connection: T;
  /** 古いサーバーを止めて起動し直した */
  replaced: boolean;
}

export async function connectOrLaunchServer<T>(host: ServerLaunchHost<T>): Promise<Connected<T>> {
  const specified = host.specifiedSocket();
  const socket = specified ?? host.defaultSocket();
  let replaced = false;
  try {
    return { connection: await host.connect(socket), replaced };
  } catch (err) {
    if (specified !== null) throw err;
    if (isOutdatedServer(err)) {
      host.log(`古いサーバーが動いているので、止めて起動し直します（${String(err)}）`);
      await host.stopOutdated(socket);
      replaced = true;
    } else {
      host.log(`${socket}にサーバーがいないので起動します（${String(err)}）`);
    }
  }
  host.launch(socket);
  const deadline = host.now() + START_TIMEOUT_MS;
  for (;;) {
    await host.sleep(RETRY_INTERVAL_MS);
    try {
      return { connection: await host.connect(socket), replaced };
    } catch (err) {
      if (host.now() >= deadline) {
        throw new Error(`起動したサーバーへ繋げません: ${String(err)}`, { cause: err });
      }
    }
  }
}
