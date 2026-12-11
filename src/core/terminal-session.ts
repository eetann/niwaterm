// 端末セッション（PTY＋VTパーサ）をコアから扱うための型。実体はコアの外側が作り、
// createSessionとして渡す。
import type {
  CopyModeInitialSelection,
  CopyModeKeyPress,
  CopyModeSelectionMode,
} from "./copy-mode";

export type CursorShape = "bar" | "block" | "underline" | "block_hollow";

/** CSSのcursorプロパティの値（OSC 22で指定される名前も同じ語彙） */
export type MouseShape =
  | "default"
  | "context-menu"
  | "help"
  | "pointer"
  | "progress"
  | "wait"
  | "cell"
  | "crosshair"
  | "text"
  | "vertical-text"
  | "alias"
  | "copy"
  | "move"
  | "no-drop"
  | "not-allowed"
  | "grab"
  | "grabbing"
  | "all-scroll"
  | "col-resize"
  | "row-resize"
  | "n-resize"
  | "e-resize"
  | "s-resize"
  | "w-resize"
  | "ne-resize"
  | "nw-resize"
  | "se-resize"
  | "sw-resize"
  | "ew-resize"
  | "ns-resize"
  | "nesw-resize"
  | "nwse-resize"
  | "zoom-in"
  | "zoom-out";

export type MouseAction = "press" | "release" | "motion";

export type MouseButton =
  | "left"
  | "right"
  | "middle"
  | "wheelUp"
  | "wheelDown"
  | "wheelLeft"
  | "wheelRight";

export interface MouseMods {
  shift?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  super?: boolean;
}

/** webview側で観測したマウス操作。RPCでそのまま運ぶためプリミティブのみで構成する */
export interface MouseEventInput {
  action: MouseAction;
  /** 押されている（または離された）ボタン。ボタンを伴わない移動はnull */
  button: MouseButton | null;
  /** ターミナル描画領域(.term)の左上を原点とするピクセル座標。領域外の負値・超過値も許容する */
  x: number;
  y: number;
  mods: MouseMods;
  /** このイベント時点でいずれかのボタンが押されているか（領域外へのドラッグ継続判定に使う） */
  anyButtonPressed: boolean;
}

/** Kitty graphicsの配置1件。座標はビューポート基準で、寸法はターミナルに伝えたセル寸法基準のピクセル */
export interface KittyPlacement {
  /** 描く画像（KittyImage.key） */
  imageKey: string;
  /** 左上のセル。上へスクロールアウトしかけた配置ではrowが負になる */
  col: number;
  row: number;
  /** セル左上からのずらし量 */
  xOffset: number;
  yOffset: number;
  /** 描画サイズ */
  width: number;
  height: number;
  /** 画像から切り出す範囲 */
  sourceX: number;
  sourceY: number;
  sourceWidth: number;
  sourceHeight: number;
  /** 負なら文字より奥、0以上なら文字より手前に描く */
  z: number;
}

export interface KittyImage {
  /**
   * 画像の世代番号。同じ画像IDの再送でも変わり、プロセス全体で一意なので
   * そのままキャッシュのキーに使える
   */
  key: string;
  width: number;
  height: number;
  /** 1ピクセル4バイトのRGBAをbase64にしたもの */
  rgbaBase64: string;
}

/** findPromptが返すプロンプトの位置。行はいずれも画面座標（スクロールバックを含む絶対行） */
export interface PromptLocation {
  /** OSC 133のAでマークされた行。プロンプトブロックの先頭で、powerlevel10kなら区切りの空行 */
  row: number;
  /** コマンドを打った行（プロンプトブロックの最終行）。単一行プロンプトならrowと同じ */
  inputRow: number;
}

export interface PtyOptions {
  /** 起動するシェルの実行コマンド。スペース区切りで単純分割される（クォート・エスケープ非対応）。省略時はOS標準シェル */
  shell?: string;
  cols: number;
  rows: number;
  cwd?: string;
  term?: string;
  /** 追加で設定する環境変数（process.envへ上書きマージする） */
  env?: Record<string, string>;
  /**
   * 指定すると、シェルの対話セッションの代わりにこのコマンドを実行する（ワンショット実行）。
   * シェルの-l -c/-Command相当でexecされるため、コマンド終了=シェルプロセス終了となり、
   * PTYのonExitが自然に発火する（popupのワンショット実行で使用）。ログインシェル経由なので
   * .zshrc/.bash_profile等でのみPATHに追加されたコマンドも解決できる
   */
  command?: string;
  /**
   * 指定すると、commandの標準出力をこのファイルパスへリダイレクトする
   * （`popup open --capture-stdout`用。UIはPTY自体に残ったまま描画され、
   * コマンドの標準出力だけを分離してファイルへ落とす。fzf-tmuxの`fzf ... > $fifo`と同じ発想）。
   * 常にWindows側の絶対パス（アプリ本体側のtmpdir()）で渡される。wsl.exeプロファイルの場合は
   * windowsPathToWslMountPathでLinux側から書けるパスへ変換した上でbash -l -c経由で実行する
   */
  captureStdoutTo?: string;
}

/**
 * `tab capture`で取り出す範囲。linesを省くと画面に見えている範囲（アクティブエリア）だけ、
 * 数値なら末尾からその行数（スクロールバックへ遡る）、"all"ならスクロールバックの先頭から
 */
export type CaptureOptions = { lines?: number | "all" };

export type TerminalSessionCallbacks = {
  /** PTY出力によりVT状態が変わった時に呼ばれる。描画スケジューリングは呼び出し側の責務 */
  onOutput?: () => void;
  /** codeはシグナル等で終了コードを持たずに終わった場合null */
  onExit?: (code: number | null) => void;
  /** シェル統合が送るOSC 7/9/1337でカレントディレクトリが変化した時に呼ばれる */
  onPwdChanged?: (cwd: string) => void;
  /** BEL文字(0x07)を受け取った時に呼ばれる */
  onBell?: () => void;
  /**
   * シェル統合が報告した実行中のコマンド行が変わった時に呼ばれる。nullは実行中のコマンドが無い
   * （プロンプトへ戻った）状態。シェル統合のOSC 133から拾う
   */
  onRunningCommandChanged?: (command: string | null) => void;
};

export type TerminalSessionOptions = PtyOptions &
  TerminalSessionCallbacks & {
    /** スクロールバックとして保持する行数の上限。省略時はghostty.ts側のフォールバック値 */
    maxScrollback?: number;
  };

/** コピーモードの描画に必要な情報。座標はすべてビューポート座標（webviewがそのまま桁×セル幅で置ける） */
export interface CopyModeRenderState {
  /** コピーモードのカーソル位置。スクロールでビューポート外へ出ている場合はnull */
  cursor: { x: number; y: number } | null;
  selectionMode: CopyModeSelectionMode;
  /** 選択範囲を行ごとの桁区間へ落としたもの（両端とも含む） */
  selectionRows: Array<{ y: number; startX: number; endX: number }>;
  /** 検索文字列に一致した箇所（ビューポート内のみ。入力中は打ちかけの文字列で先行表示する） */
  searchRows: Array<{ y: number; startX: number; endX: number }>;
  /** 検索文字列の入力中に表示するプロンプト（"/foo" / "?foo"）。入力中でなければnull */
  searchPrompt: string | null;
  /** 「パターンが見つかりません」等の一時メッセージ。無ければnull */
  message: string | null;
}

export interface TerminalRenderState {
  kind: "terminal";
  html: string;
  /**
   * インデックス指定色（SGRの30-37・38;5;N等）用のパレットCSS。中身は
   * `:root{--vt-palette-0: #...;...}` の256色分で、htmlはこれをvar()で参照する。
   * 内容が前回と変わったときだけ入り、変化なしならnull（index.tsが差分を判定する）
   */
  paletteCss: string | null;
  cursorX: number;
  cursorY: number;
  cursorVisible: boolean;
  cursorShape: CursorShape;
  /** ビューポートが最新行に追従しているか。falseはスクロールバックを閲覧中 */
  viewportPinned: boolean;
  /**
   * htmlのビューポート先頭が画面座標（スクロールバックを含む絶対行）の何行目か。webviewが
   * 表示中のHTML上の位置を画面座標へ直すのに使う（ドラッグ選択中は描画を保留するため、
   * bun側の現在のビューポート位置とずれていることがある）
   */
  viewportOffset: number;
  /** アプリがマウスレポートを有効にしているか（trueならwebview側はマウス操作を転送する） */
  mouseTracking: boolean;
  /** ボタン非押下時の移動も報告が要るモード（DECSET 1003）か */
  mouseAnyMotion: boolean;
  /** アプリがOSC 22で指定したマウスポインタの形（CSSのcursorの値） */
  mouseShape: MouseShape;
  /** vi風コピーモード中の状態。コピーモードでなければnull */
  copyMode: CopyModeRenderState | null;
  /** Kitty graphics protocolで表示した画像の配置（ビューポートに掛かっているもののみ） */
  kittyPlacements: KittyPlacement[];
  /**
   * kittyPlacementsが参照する画像。rgbaBase64がnullのものは同じウィンドウへ送信済みのため
   * 中身を省いたもの（index.tsのdropSentKittyImages）で、webviewは手元のキャッシュを使う
   */
  kittyImages: Array<Omit<KittyImage, "rgbaBase64"> & { rgbaBase64: string | null }>;
  /**
   * アプリが同期出力（DEC 2026）で描画を保留している間に、保留の開始時点のフレームを
   * 返しているか。trueの間はhtmlが変わらないため、webviewは同じ内容の差し替えを省ける
   */
  renderHeld: boolean;
}

/** 端末1枚ぶんの操作口 */
export interface TerminalSession {
  write(data: string | Uint8Array): void;
  /** シェルの起動を待ってからコマンドを流し込む */
  runCommandWhenReady(command: string): void;
  paste(text: string): void;
  mouseEvent(ev: MouseEventInput): void;
  isCopyMode(): boolean;
  enterCopyMode(selection?: CopyModeInitialSelection): void;
  exitCopyMode(): void;
  /** コピーモードでない・未割当のキーならfalse */
  handleCopyModeKey(press: CopyModeKeyPress): boolean;
  /** サイズが変わったらtrue */
  resize(cols: number, rows: number, cellWidthPx: number, cellHeightPx: number): boolean;
  setCellSize(cellWidthPx: number, cellHeightPx: number): void;
  setMaxScrollback(lines: number): void;
  scroll(deltaLines: number): void;
  scrollToTop(): void;
  scrollToBottom(): void;
  /** 飛べるプロンプトが無ければfalse */
  jumpPrompt(direction: "up" | "down"): boolean;
  renderState(): TerminalRenderState;
  dumpText(opts?: CaptureOptions): string;
  /** 実行中のコマンド行。プロンプトに居ればnull */
  getRunningCommand(): string | null;
  /** PTYを経由せず画面へ直接文字列を書く */
  showNotice(text: string): void;
  /** 通知先を差し替える（ポップアップからタブへの昇格用） */
  setCallbacks(next: TerminalSessionCallbacks): void;
  dispose(): void;
}

/** 端末セッションを作る関数 */
export type CreateTerminalSession = (opts: TerminalSessionOptions) => TerminalSession;
