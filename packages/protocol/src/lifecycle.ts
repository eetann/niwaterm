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

/** サーバーの今の様子を返す呼び出し（`niwa server status`） */
export const SERVER_STATUS = "server.status";

export interface ServerStatusClient {
  /** helloで名乗ったクライアントの名前（`gui`・`niwa`など） */
  client: string;
  /** GUIの機能の頼み先として名乗っている（`gui.register`） */
  gui: boolean;
}

/** `server.status`の答え */
export interface ServerStatus {
  pid: number;
  appVariant: string;
  /** サーバーの版 */
  version: string;
  /** 待ち受けているソケット */
  socket: string;
  /** 状態ディレクトリ。無ければnull */
  stateDir: string | null;
  /** 起動した時刻（UNIX時間のミリ秒） */
  startedAt: number;
  /** 繋いでいるクライアント（問い合わせた接続も含む） */
  clients: ServerStatusClient[];
  /** 動かしている端末の数 */
  terminals: number;
  /** サーバーが動いているOS。接続先のホストのパスを組むのに使う（古いサーバーは返さない） */
  platform?: "win32" | "darwin" | "linux";
  /** サーバーのホームディレクトリ（古いサーバーは返さない） */
  homeDir?: string | null;
}
