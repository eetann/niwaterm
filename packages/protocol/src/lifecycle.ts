// サーバーの止め方と、止まることのクライアントへの知らせ

/** 状態を保存してサーバーを止める呼び出し。答えを返してから止まる */
export const SERVER_SHUTDOWN = "server.shutdown";

/** サーバーが止まる直前に、`model.subscribe`した接続へ送る知らせ */
export const SERVER_EXITING = "server.exiting";

export interface ServerExitingParams {
  /** `allClosed`は最後のタブが閉じた、`shutdown`は`server.shutdown`で止められた */
  reason: "allClosed" | "shutdown";
}

export function serverExitingOf(params: unknown): ServerExitingParams | null {
  const reason = (params as { reason?: unknown } | null)?.reason;
  return reason === "allClosed" || reason === "shutdown" ? { reason } : null;
}
