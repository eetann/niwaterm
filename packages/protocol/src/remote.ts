// 別のPC・スマホから繋ぐための、tailnetのアドレスでの待ち受け（ADR 0013、apps/server/src/remote.rs）

/** tailnetで待ち受ける。`params`は`RemoteOpenParams`。答えは`RemoteStatus`で、開けなければエラー */
export const SERVER_REMOTE_OPEN = "server.remote.open";

/** tailnetでの待ち受けをやめ、tailnetから繋いでいる接続も切る。答えは`RemoteStatus` */
export const SERVER_REMOTE_CLOSE = "server.remote.close";

/** tailnetでの待ち受けの様子。答えは`RemoteStatus` */
export const SERVER_REMOTE_SHOW = "server.remote.show";

export interface RemoteOpenParams {
  /** 待ち受けるポート。省くと前に開いた番号か、アプリ名ごとの既定の番号（塞がっていれば空き番号） */
  port?: number;
}

export interface RemoteStatus {
  /** 開いている（開けずに開き直しを試し続けている間も含む） */
  open: boolean;
  /**
   * 開いているときに使うポート。閉じているときは次に開くときに使う番号（前に開いた番号）で、一度も開いていなければnull
   */
  port: number | null;
  /** このアプリ名の既定のポート */
  defaultPort: number;
  /** 待ち受けているアドレス（`100.x.y.z:port`など）。開けていなければ空 */
  listening: string[];
  /** 開くのを試している最中 */
  opening: boolean;
  /** 開き直しを試し続けているときの、最後に開けなかった理由 */
  lastError: string | null;
}

/** サーバーのRust側から届く答え（apps/server/src/remote.rsの`Remote::answer`） */
export interface RemoteAnswer {
  error: string | null;
  status: RemoteStatus;
}

export function remoteOpenParamsOf(params: unknown): RemoteOpenParams | null {
  if (params === undefined || params === null) return {};
  if (typeof params !== "object") return null;
  const port = (params as { port?: unknown }).port;
  if (port === undefined) return {};
  if (typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535) {
    return { port };
  }
  return null;
}
