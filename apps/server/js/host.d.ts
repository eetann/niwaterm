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
  /** スクロールバックの行数の上限 */
  scrollback?: number;
}

/** 端末の出来事（apps/server/src/terminal.rsの`Notice::to_json`と、起動の結果） */
type TerminalEvent =
  | { type: "spawned" }
  | { type: "spawnFailed"; message: string }
  | { type: "title"; title: string }
  | { type: "pwd"; pwd: string }
  | { type: "bell" }
  /** OSC 52でアプリがクリップボードへ書いた */
  | { type: "clipboard"; text: string }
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
  /** `--state-dir`。無ければワークスペースの状態を保存も復元もしない */
  stateDir: string | null;
  platform: "win32" | "darwin" | "linux";
  /** ホームディレクトリ。分からなければnull */
  homeDir: string | null;
  /** `--app-variant`。CLIへの応答で名乗るアプリ名 */
  appVariant: string;
  /** サーバーのプロセスID */
  pid: number;
  /** サーバーの版 */
  version: string;
  /** 待ち受けているソケット */
  socket: string;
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
  resizeTerminal(
    id: string,
    cols: number,
    rows: number,
    cellWidth: number,
    cellHeight: number,
  ): void;
  // 端末への操作（apps/server/js/session.tsの`SessionHost`）。起動を頼んだ直後に呼んでも届く
  writeTerminal(id: string, text: string): void;
  writeTerminalBytes(id: string, bytes: number[]): void;
  pasteTerminal(id: string, text: string): void;
  /** シェルが入力を受け取れるようになってから流す。`timeoutMs`を過ぎたら待たずに流す */
  runTerminalCommand(id: string, command: string, timeoutMs: number): void;
  /** PTYを経由せず画面へ直接書く */
  noticeTerminal(id: string, text: string): void;
  setTerminalScrollback(id: string, lines: number): void;
  /** 正本から文字を取り出す。`lines`は"all"・行数・nullのJSON。まだ起動していない端末は空 */
  captureTerminal(id: string, lines: string): string;
  /** 状態ディレクトリのファイル。無い（`--state-dir`が無いときも）ならundefined。`--state-dir`が無ければ書くと投げる */
  readStateFile(name: string): string | undefined;
  writeStateFile(name: string, text: string): void;
  /** ディレクトリがあるか */
  dirExists(path: string): boolean;
  /** ファイルがあるか */
  fileExists(path: string): boolean;
  /**
   * 接続`conn`が送ってきた手元の設定ファイル（`files`は相対パス→中身のJSON）を一時ディレクトリへ書き直し、
   * `entry`の絶対パスを返す。ディレクトリの外を指すパスがあれば投げる
   */
  writeGuestConfig(conn: number, entry: string, files: string): string;
  /** 接続`conn`の設定のディレクトリを消す */
  removeGuestConfig(conn: number): void;
  /** 一時ファイルを置くディレクトリ（`popup open --capture-stdout`の受け渡し） */
  tempDir(): string;
  /** `path`の中身を読んで消す。無ければnull */
  takeFile(path: string): number[] | null;
  /**
   * PTYを使わずに子プロセスを動かす。`options`はpackages/core/process-run.tsの`RunProcessOptions`のJSON。
   * 終わると`__niwaServer.process(id, …)`へ`{ exitCode, stdout, stderr }`か`{ error }`が届く
   */
  runProcess(id: number, options: string): void;
  /**
   * tailnetでの待ち受けへの頼み。`request`はjs/remote.tsの`RemoteRequest`のJSON。
   * 答えは`__niwaServer.remote(id, …)`へpackages/protocol/src/remote.tsの`RemoteAnswer`で届く
   */
  remote(id: number, request: string): void;
  /** ログインしたときに起動する登録の様子（packages/protocol/src/autostart.tsの`AutostartStatus`のJSON） */
  autostartShow(): string;
  /** ログインしたときに起動するよう登録する・外す。答えは`autostartShow`と同じ。できなければ投げる */
  autostartSet(enabled: boolean): string;
  /** イベントループを終えてサーバーを止める */
  exit(): void;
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
  /** helloを受けて繋いだ。`remote`はホストPCの外から繋いできたか */
  connected(conn: number, client: string, remote: boolean): void;
  message(conn: number, text: string): void;
  disconnected(conn: number): void;
  /** 端末へ入力してくる接続が替わった。同じ接続が打ち続ける間は呼ばない */
  typed(conn: number): void;
  timer(id: number): void;
  /** 端末の出来事。`text`は`TerminalEvent`のJSON */
  terminal(id: string, text: string): void;
  /** `runProcess`で動かした子プロセスが終わった。`text`は結果のJSON */
  process(id: number, text: string): void;
  /** `remote`の頼みの答え。`text`は`RemoteAnswer`のJSON */
  remote(id: number, text: string): void;
}

declare const __host: NiwaServerHost;
// oxlint-disable-next-line no-var -- globalThisへの代入を型で受けるにはvarで宣言する
declare var __niwaServer: NiwaServerEntry;
