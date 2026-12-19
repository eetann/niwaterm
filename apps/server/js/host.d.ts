// サーバーの内蔵QuickJSにRust側（apps/server/src/js.rs）が置く口

interface NiwaServerHost {
  /** 接続`conn`の制御チャネルへJSONの文字列を送る */
  send(conn: number, text: string): void;
  /** 接続を切る（それまでに送ったものは届けてから切る） */
  close(conn: number): void;
  /** `ms`ミリ秒後に`__niwaServer.timer(id)`を呼ばせる。同じidは置き換える */
  setTimer(id: number, ms: number): void;
  clearTimer(id: number): void;
  log(level: "log" | "error", message: string): void;
}

/** Rust側が出来事を伝えるときに呼ぶ関数 */
interface NiwaServerEntry {
  connected(conn: number, client: string): void;
  message(conn: number, text: string): void;
  disconnected(conn: number): void;
  timer(id: number): void;
}

declare const __host: NiwaServerHost;
// oxlint-disable-next-line no-var -- globalThisへの代入を型で受けるにはvarで宣言する
declare var __niwaServer: NiwaServerEntry;
