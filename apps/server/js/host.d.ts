// サーバーの内蔵QuickJSにRust側（apps/server/src/js.rs）が置く口

/** `__host.spawnTerminal`へJSONで渡す起動オプション（apps/server/src/server.rsの`spawn_options`が読む） */
interface SpawnTerminalOptions {
  /** 起動コマンドそのもの。あればshellより優先する */
  argv?: string[];
  shell?: string;
  cwd?: string;
  /** シェルへ足す環境変数 */
  env?: Record<string, string>;
  cols: number;
  rows: number;
}

/** 端末の出来事（apps/server/src/terminal.rsの`Notice::to_json`と、起動の結果） */
type TerminalEvent =
  | { type: "spawned" }
  | { type: "spawnFailed"; message: string }
  | { type: "title"; title: string }
  | { type: "pwd"; pwd: string }
  | { type: "bell" }
  | {
      type: "prompt";
      kind: "promptStart" | "inputStart" | "outputStart" | "commandEnd";
      command: string;
      exitCode: number | null;
    }
  /** シェルが終わった。この端末の最後の出来事 */
  | { type: "exit"; code: number | null };

/** `__host.options`（JSON）。Rust側のapps/server/src/server.rsが作る */
interface ServerOptions {
  /** `--config`で渡された設定ファイル */
  config: string | null;
  /** `@niwaterm/config`として読ませるファイル */
  packageEntry: string | null;
}

interface NiwaServerHost {
  /** 起動時の設定（`ServerOptions`のJSON） */
  options: string;
  /** 接続`conn`の制御チャネルへJSONの文字列を送る */
  send(conn: number, text: string): void;
  /** 接続を切る（それまでに送ったものは届けてから切る） */
  close(conn: number): void;
  /** `ms`ミリ秒後に`__niwaServer.timer(id)`を呼ばせる。同じidは置き換える */
  setTimer(id: number, ms: number): void;
  clearTimer(id: number): void;
  /**
   * シェルを起動する。`options`は`SpawnTerminalOptions`のJSON。結果は`__niwaServer.terminal(id, …)`へ
   * `spawned`か`spawnFailed`で届く
   */
  spawnTerminal(id: string, options: string): void;
  /** シェルを止める。止まったら`exit`が届く */
  killTerminal(id: string): void;
  resizeTerminal(id: string, cols: number, rows: number): void;
  /** 接続`conn`のチャネル`channel`へ、端末のスナップショットとそれ以降の出力を流す */
  attachTerminal(conn: number, id: string, channel: number): void;
  detachTerminal(conn: number, channel: number): void;
  // 設定VM（apps/server/js/config.tsの`ConfigHost`）
  configOpen(
    entry: string,
    packageEntry: string,
    answer: (id: number, method: string, args: string) => string,
  ): number;
  configLoad(handle: number): string;
  configCommit(handle: number): void;
  configDiscard(handle: number): void;
  configCall(handle: number, id: number, args: string): string;
  configSettle(handle: number, request: number, ok: boolean, value: string): string;
  configRelease(handle: number, id: number): void;
  configDispose(handle: number): void;
  /** ファイルごとの`[更新時刻, 大きさ]`（無ければnull）のJSON。設定ファイルの変更の見張りに使う */
  statFiles(paths: string[]): string;
  log(level: "log" | "error", message: string): void;
}

/** Rust側が出来事を伝えるときに呼ぶ関数 */
interface NiwaServerEntry {
  connected(conn: number, client: string): void;
  message(conn: number, text: string): void;
  disconnected(conn: number): void;
  timer(id: number): void;
  /** 端末の出来事。`text`は`TerminalEvent`のJSON */
  terminal(id: string, text: string): void;
}

declare const __host: NiwaServerHost;
// oxlint-disable-next-line no-var -- globalThisへの代入を型で受けるにはvarで宣言する
declare var __niwaServer: NiwaServerEntry;
