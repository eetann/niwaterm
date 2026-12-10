// tile-layout.ts（純粋な木構造）と TerminalSession（I/O）を束ねる、状態を持つ層。
// 1つのBoardが1本のTileツリーを保持する（ADR 0006）。workspace.tsがBoardを複数束ね、
// bun/index.tsはworkspace-manager.ts経由でのみタイル・タブ・PTYを操作する。
import type { BrowserRenderState, BrowserTabState } from "./browser-tab";
import type { CopyModeInitialSelection, CopyModeKeyPress } from "./copy-mode";
import type { MouseEventInput } from "./ghostty";
import { APP_VARIANT } from "./app-variant.generated";
import { getWslBridgePort, ipcSocketPath } from "./ipc-server";
import {
  EPHEMERAL_TAB_VAR_KEYS,
  type PersistedBrowserTab,
  type PersistedTab,
  type PersistedTerminalTab,
  type RestoredTreeMeta,
} from "./persistence";
import {
  addTabToTile,
  closeTabInTile,
  findNode,
  focusNeighbor,
  listLeaves,
  moveTabToNewSplit,
  moveTabToTile,
  nextTabId,
  resizeInDirection,
  resizeSplit,
  splitTile,
  switchActiveTab,
  toFlexDirection,
  type SplitOrientation,
  type SplitPlacement,
  type TabId,
  type TileId,
  type TileNode,
} from "./tile-layout";
import {
  type CaptureOptions,
  createTerminalSession,
  type TerminalRenderState,
  type TerminalSession,
} from "./terminal-session";
import { resolveActualCwd } from "./wsl-cwd";

export type BoardId = string;

/** ベルが鳴ったことを表すタブ変数のキー。値は"1"で、既読時はキーごと削除する */
export const BELL_TAB_VAR = "bell";

/** エージェントの状態を表すタブ変数のキー。contrib/agent-integration/のhooksが書き込む */
export const AGENT_STATUS_TAB_VAR = "agent_status";

export type TabRenderState = TerminalRenderState | BrowserRenderState;

/** タブの種別と、種別ごとに一覧へ出す状態 */
export type TabKindEntry = { kind: "terminal"; exited: boolean } | { kind: "browser"; url: string };

export interface BoardRenderState {
  layout: TileNode;
  focusedTileId: TileId;
  tabs: Record<TabId, TabRenderState>;
  /** ユーザーがサイドバーから設定したタブ名。未設定のタブは含まれない（表示側で連番にフォールバック） */
  tabNames: Record<TabId, string>;
  /** ユーザーがサイドバーから設定したタイル名。未設定のタイルは含まれない（表示側で連番にフォールバック） */
  tileNames: Record<TileId, string>;
  /** 一時的にズーム表示中のtileId（tmuxのresize-pane -Z相当）。永続化はしない（起動のたびnullに戻る） */
  zoomedTileId: TileId | null;
  /** フォーカスしている間だけタイルをズームするタブ */
  autoZoomTabIds: TabId[];
  /** ベルが鳴ったまま未読のタブ。タブバーの印に使う（サイドバーはtabVarsの"bell"を直接見る） */
  bellTabIds: TabId[];
}

/** 外部（popup.ts）からTerminalSessionを編入する際に渡すメタ情報。adoptTab参照 */
export interface AdoptTabMeta {
  cols: number;
  rows: number;
  shell?: string;
  vars?: Record<string, string>;
}

export type GetTabVarResult =
  | { found: true; value: string }
  | { found: false; reason: "tab-not-found" | "not-set" };

export type BoardOptions = {
  initialCols: number;
  initialRows: number;
  /** tile/tabのid採番。複数Boardインスタンス間でのid衝突を避けるため外部（workspace-manager.ts）から注入する */
  genTileId: () => TileId;
  genTabId: () => TabId;
  /** 永続化からの復元時に渡す既存の木構造（tileId/tabIdは採番済み）。省略時は単一leaf・単一タブで新規作成する */
  initialTree?: TileNode;
  /** initialTree指定時のみ意味を持つ。永続化から復元したタブごとのメタ情報・タイル名・フォーカス先leaf。省略時は各タブをterminal・メタ情報なしとして復元する */
  restoredMeta?: RestoredTreeMeta;
  /**
   * 新規作成時（initialTree省略時）の最初のタブに使うcwd。省略時はgetDefaultCwd()（config指定値）、
   * それも省略時はpty.ts側のOS標準（homedir）を使う
   */
  initialCwd?: string;
  /** 描画すべき変化が生じた時に呼ばれる。描画スケジューリングは呼び出し側の責務 */
  onDirty: () => void;
  /** 最後の1タブのプロセスが終了した時に呼ばれる。アプリを終了するかどうかの判断は呼び出し側の責務 */
  onAllTabsClosed: () => void;
  /**
   * 新規タブ作成時に使うデフォルトシェルを取得する。省略時はpty.ts側のOS標準シェルを使う。
   * 呼び出し毎に評価する（設定ファイルのホットリロードを反映するため、生成時に値を固定しない）
   */
  getDefaultShell?: () => string | undefined;
  /**
   * 新規Board作成時（initialTree省略時）の最初のタブに使うデフォルトcwdを取得する。
   * 省略時・戻り値undefinedはpty.ts側のOS標準ホームディレクトリを使う。
   * getDefaultShellと同様、呼び出し毎に評価する（設定ファイルのホットリロードを反映するため）
   */
  getDefaultCwd?: () => string | undefined;
  /**
   * タブ追加・タイル分割で開くタブのcwdを、今のタブからの引き継ぎより優先して決める
   * （board.newTabCwd: "worktree"のときのBoardの紐づけワークツリー）。
   * 戻り値undefinedは従来どおり引き継ぐ。getDefaultShellと同様、呼び出し毎に評価する
   */
  getNewTabCwd?: () => string | undefined;
  /**
   * 新しく起動するタブのスクロールバック保持行数を取得する。省略時はterminal-session側の既定値。
   * getDefaultShellと同様、呼び出し毎に評価する
   */
  getMaxScrollback?: () => number;
  /** タブのPTYがBEL文字(0x07)を出力した時に呼ばれる。マーク・通知の要否判断は呼び出し側の責務 */
  onBell?: (tabId: TabId) => void;
  /**
   * 復元したタブで前回実行中だったコマンドを、打ち直すコマンドへ変換する。打ち直さないならnull。
   * 判定（Boardの切り替え・許可リスト）は呼び出し側の責務。PTYを起動する瞬間に呼ぶので、
   * 設定の読み込みより先にBoardを復元しても最新の設定で判定される
   */
  resolveResumeCommand?: (command: string) => string | null;
  /** テスト時にfakeへ差し替えるためのDI */
  createSession?: typeof createTerminalSession;
};

export function createBoard(opts: BoardOptions) {
  const createSession = opts.createSession ?? createTerminalSession;
  // 通知先のWorkspaceは固定ではない。Boardごと別ワークスペースへ移せる（workspace.tsの
  // detachBoard/adoptBoard）ため、opts.onAllTabsClosedを直接呼ばず差し替え可能な変数で持つ
  let onAllTabsClosed = opts.onAllTabsClosed;
  const sessions = new Map<TabId, TerminalSession>();
  const browserTabs = new Map<TabId, BrowserTabState>();
  const sizeByTabId = new Map<TabId, { cols: number; rows: number }>();
  // 実際に使われた起動シェルコマンド（例: "wsl.exe -d NixOS"）。OSC7報告のcwdをWindows側から
  // アクセス可能な形式へ変換する要否判定（wsl-cwd.ts）に使う
  const shellByTabId = new Map<TabId, string | undefined>();
  const tabVars = new Map<TabId, Map<string, string>>();
  // タブ・タイル名。getPersistableTabs/listTileNames経由で永続化対象になる
  const tabNames = new Map<TabId, string>();
  const tileNames = new Map<TileId, string>();
  // シェル統合が報告した、タブで今実行中のコマンド行。永続化して次回起動時の打ち直しに使う
  const runningCommandByTabId = new Map<TabId, string>();
  // レイアウトプリセットのどのタブ定義から作られたか（layout-apply.tsのslotPath）。プリセットで
  // 組み直す起動時に、前回のタブの実行中コマンドを同じ定義のタブへ引き継ぐ対応付けに使う
  const layoutSlotByTabId = new Map<TabId, string>();
  // 一時的にズーム表示中のtileId。tree構造自体は変更しない（表示上どのleafを全画面表示するかという
  // 描画側の関心事のため）。closeTile/splitTile/focus変更で対象が意味を失う場合はクリアする
  let zoomedTileId: TileId | null = null;
  // フォーカスしている間だけタイルをズームするタブ（右クリックメニュー・tab auto-zoom）。永続化対象
  const autoZoomTabIds = new Set<TabId>();
  // syncAutoZoomが自分でズームしたタイル。手動でズームを切り替えたらnullへ戻し、
  // 利用者が自分で掛けたズームをフォーカス移動のたびに勝手に解除しないようにする
  let autoZoomedTileId: TileId | null = null;
  // syncAutoZoomが前回見た「フォーカス中タイルのアクティブタブ」。変化した瞬間だけズームを切り替える
  let lastFocusedTabId: TabId | null = null;

  // プロセスが異常終了したまま残しているタブ（handleTabProcessExit参照）。PTYはもう居ないので
  // 入力は送らず、キー入力をタブを閉じる合図として扱う
  const exitedTabs = new Set<TabId>();

  const genTileId = opts.genTileId;
  const genTabId = opts.genTabId;

  // PTY起動をwebview側の実測cols/rowsが届くまで保留中のタブ。新規タイル作成時・
  // アプリ起動時の全タブに使う固定値/分割元の全体サイズは実際の表示領域と一致しないことが多く、
  // 「起動直後にresizeで送り直す」設計だとSIGWINCH到達が子プロセスのシグナルハンドラ登録に
  // 間に合わず、取りこぼしたまま二度と追従しない（popup.tsのspawnSession保留パターンと
  // 同じ理由）。正しいサイズが判明するまでPTY自体を起動しないことでこの競合を避ける
  const pendingSpawnByTabId = new Map<
    TabId,
    {
      shellOverride?: string;
      cwd?: string;
      command?: string;
      initialCommands?: string[];
      /** 前回の終了時に実行中だったコマンド。起動時に打ち直す */
      resumeCommand?: string;
      /**
       * resumeCommandを打ち直すと決定済みか。falseならPTY起動時にresolveResumeCommandで判定する
       * （trueはレイアウトプリセットで組み直したタブで、判定を済ませてから渡される）
       */
      resumeApproved?: boolean;
      /** 起動前に届いたキー入力（tab send-keys等）。起動直後にそのままPTYへ書く */
      queuedInput?: string;
    }
  >();

  /** webview側の初回resize到達まで実際のPTY起動を保留する。sizeByTabIdはまだ確定しない */
  function spawnSessionPending(
    tabId: TabId,
    shellOverride?: string,
    cwd?: string,
    command?: string,
  ): void {
    pendingSpawnByTabId.set(tabId, { shellOverride, cwd, command });
    shellByTabId.set(tabId, shellOverride ?? opts.getDefaultShell?.());
  }

  function spawnSession(
    tabId: TabId,
    cols: number,
    rows: number,
    shellOverride?: string,
    cwd?: string,
    command?: string,
  ): void {
    sizeByTabId.set(tabId, { cols, rows });
    const shell = shellOverride ?? opts.getDefaultShell?.();
    shellByTabId.set(tabId, shell);
    const session = createSession({
      cols,
      rows,
      shell,
      cwd,
      command,
      // シェル統合スクリプトやタブ内のCLI呼び出しが`--tab`省略でこのタブを指せるようにする。
      // NIWATERM_SOCKET/NIWATERM_BRIDGE_PORTはniwaterm CLIが接続先を自インスタンスへ
      // 固定するために使う（devビルドと普段遣いビルドを同時に動かした際の混線防止）
      env: {
        NIWATERM_TAB_ID: tabId,
        NIWATERM_SOCKET: ipcSocketPath(),
        NIWATERM_BRIDGE_PORT: String(getWslBridgePort() ?? ""),
        NIWATERM_APP_VARIANT: APP_VARIANT,
      },
      maxScrollback: opts.getMaxScrollback?.(),
      onOutput: () => opts.onDirty(),
      onExit: (code) => handleTabProcessExit(tabId, code),
      // OSC 7等で報告された実際のcwdをtabVarsへ反映する（split-tile/newTabのcwd省略時デフォルトにも使う）
      onPwdChanged: (cwd) => setTabVar(tabId, "cwd", cwd),
      onBell: () => opts.onBell?.(tabId),
      onRunningCommandChanged: (command) => setRunningCommand(tabId, command),
    });
    sessions.set(tabId, session);
  }

  function setRunningCommand(tabId: TabId, command: string | null): void {
    if (command === null) runningCommandByTabId.delete(tabId);
    else runningCommandByTabId.set(tabId, command);
    // 描画は変わらないが、終了時に何が動いていたかを保存させるためにdirtyを立てる
    markDirty();
  }

  /**
   * 永続化からの復元専用。初期構築フェーズ（createBoard呼び出し中）はonDirtyを呼ばない既存方針を
   * 踏襲するため、setTabVar/setTabName等の公開セッターは経由せずtabVars/tabNames/browserTabsへ直接書き込む。
   * PTY起動はwebview側の実測cols/rowsが届く（handleResize）までspawnSessionPendingで保留する
   * （前回終了時の保存済みサイズは今回起動時のウィンドウサイズと一致するとは限らないため）。
   * タブ変数のうちEPHEMERAL_TAB_VAR_KEYSは復元しない
   */
  function restoreTab(tabId: TabId, meta: PersistedTab | undefined): void {
    if (meta?.name !== undefined) tabNames.set(tabId, meta.name);
    if (meta?.autoZoom) autoZoomTabIds.add(tabId);
    if (meta?.vars) {
      const entries = Object.entries(meta.vars).filter(([key]) => !EPHEMERAL_TAB_VAR_KEYS.has(key));
      if (entries.length > 0) tabVars.set(tabId, new Map(entries));
    }
    if (meta?.kind === "browser") {
      browserTabs.set(tabId, { url: meta.url });
      return;
    }
    const shell = meta?.kind === "terminal" ? meta.shell : undefined;
    // vars.cwdはOSC7報告の生値（WSL変換前）。actualCwdOfと同じ変換を復元時にも適用する
    const rawCwd = meta?.vars?.["cwd"];
    const cwd = rawCwd !== undefined ? resolveActualCwd(rawCwd, shell) : opts.getDefaultCwd?.();
    spawnSessionPending(tabId, shell, cwd);
    if (meta?.kind !== "terminal") return;
    if (meta.layoutSlot !== undefined) layoutSlotByTabId.set(tabId, meta.layoutSlot);
    const pending = pendingSpawnByTabId.get(tabId);
    if (pending && meta.runningCommand !== undefined) pending.resumeCommand = meta.runningCommand;
  }

  let tree: TileNode;
  let focusedTileId: TileId;
  if (opts.initialTree) {
    tree = opts.initialTree;
    const leaves = listLeaves(tree);
    const meta = opts.restoredMeta;
    const requestedFocus = meta?.focusedTileId;
    focusedTileId =
      requestedFocus && findNode(tree, requestedFocus) ? requestedFocus : leaves[0].id;
    for (const leaf of leaves) {
      const tileName = meta?.tileNames.get(leaf.id);
      if (tileName !== undefined) tileNames.set(leaf.id, tileName);
      for (const tabId of leaf.tabIds) {
        restoreTab(tabId, meta?.tabMeta.get(tabId));
      }
    }
  } else {
    const firstTabId = genTabId();
    const firstTileId = genTileId();
    tree = { kind: "leaf", id: firstTileId, tabIds: [firstTabId], activeTabId: firstTabId };
    focusedTileId = firstTileId;
    spawnSessionPending(firstTabId, undefined, opts.initialCwd ?? opts.getDefaultCwd?.());
  }

  /** 描画すべき変化を通知する。フォーカス・タブ切替を伴う変化もあるので、先に自動ズームを合わせる */
  function markDirty(): void {
    syncAutoZoom();
    opts.onDirty();
  }

  function focusedActiveTabId(): TabId | null {
    const leaf = findNode(tree, focusedTileId);
    return leaf?.kind === "leaf" ? leaf.activeTabId : null;
  }

  /**
   * フォーカス中タイルのアクティブタブが変わった瞬間だけ、自動ズームを掛け外しする。
   * 毎回の状態から決めないのは、自動ズーム中に手動で解除したとき、次の変化で掛け直してしまうため
   */
  function syncAutoZoom(): void {
    const current = focusedActiveTabId();
    if (current === lastFocusedTabId) return;
    lastFocusedTabId = current;
    if (autoZoomedTileId !== null) {
      if (zoomedTileId === autoZoomedTileId) zoomedTileId = null;
      autoZoomedTileId = null;
    }
    // 手動のズームが掛かっていれば上書きしない（別タイルへのフォーカス移動では既に解除されている）
    if (current !== null && autoZoomTabIds.has(current) && zoomedTileId === null) {
      zoomedTileId = focusedTileId;
      autoZoomedTileId = focusedTileId;
    }
  }

  // 復元直後にフラグ付きのタブへフォーカスしていれば、起動した時点でズームしておく
  syncAutoZoom();

  function disposeSessions(tabIds: TabId[]): void {
    for (const tabId of tabIds) {
      sessions.get(tabId)?.dispose();
      sessions.delete(tabId);
      sizeByTabId.delete(tabId);
      shellByTabId.delete(tabId);
      browserTabs.delete(tabId);
      pendingSpawnByTabId.delete(tabId);
      exitedTabs.delete(tabId);
      runningCommandByTabId.delete(tabId);
      layoutSlotByTabId.delete(tabId);
      autoZoomTabIds.delete(tabId);
    }
  }

  function applyCloseResult(newTree: TileNode, closedTabIds: TabId[], closedTileId?: TileId): void {
    tree = newTree;
    disposeSessions(closedTabIds);
    for (const tabId of closedTabIds) {
      tabVars.delete(tabId);
      tabNames.delete(tabId);
    }
    if (closedTileId) tileNames.delete(closedTileId);
    if (!findNode(tree, focusedTileId)) {
      focusedTileId = listLeaves(tree)[0]?.id ?? focusedTileId;
    }
    if (zoomedTileId && !findNode(tree, zoomedTileId)) zoomedTileId = null;
    markDirty();
  }

  /**
   * シェルが終了した時の挙動。終了コード0（exitで抜けた等）ならそのタブを閉じる。
   * それ以外（非0・シグナルで落とされた）はタブを閉じずに終了した旨を表示して残し、
   * 次のキー入力で閉じる。
   *
   * 異常終了で閉じないのは、OSのシャットダウンやWSLの停止で全タブのプロセスがまとめて
   * 殺されたとき、閉じたタブ・空になったBoardが順にworkspaces.jsonへ保存され、
   * 次回起動時にBoardごと消えてしまうため
   */
  function handleTabProcessExit(tabId: TabId, code: number | null): void {
    if (code === 0) {
      closeExitedTab(tabId);
      return;
    }
    exitedTabs.add(tabId);
    const reason = code === null ? "シグナルで終了" : `exit code ${code}`;
    sessions
      .get(tabId)
      ?.showNotice(`\r\n[プロセスが終了しました (${reason})。何かキーを押すとタブを閉じます]\r\n`);
  }

  // そのタブだけ閉じる（同じタイルに他のタブが残っていればタイルは維持）。
  // Board最後のタブだった場合はBoardごと畳む（onAllTabsClosed）
  function closeExitedTab(tabId: TabId): void {
    const leaf = listLeaves(tree).find((l) => l.tabIds.includes(tabId));
    if (!leaf) return;
    const result = closeTabInTile(tree, leaf.id, tabId);
    if (!result) return;
    if (result.tree === null) {
      disposeSessions([tabId]);
      tabNames.delete(tabId);
      onAllTabsClosed();
      return;
    }
    applyCloseResult(result.tree, [tabId], result.tileClosed ? leaf.id : undefined);
  }

  /**
   * OSC 7等でタブが実際に報告してきたcwd（tabVarsの"cwd"）。未報告ならundefined。
   * WSLプロファイルのタブはWindows側のBun.spawnが解釈できるUNC形式へ変換する（wsl-cwd.ts）
   */
  function actualCwdOf(tabId: TabId): string | undefined {
    const raw = tabVars.get(tabId)?.get("cwd");
    if (raw === undefined) return undefined;
    return resolveActualCwd(raw, shellByTabId.get(tabId));
  }

  function splitTileById(
    tileId: TileId,
    orientation: SplitOrientation,
    ratio?: number,
    cwd?: string,
  ): { tileId: TileId; tabId: TabId } | null {
    const target = findNode(tree, tileId);
    if (!target || target.kind !== "leaf") return null;
    const newSplitId = genTileId();
    const newTileId = genTileId();
    const newTabId = genTabId();
    const result = splitTile(
      tree,
      tileId,
      toFlexDirection(orientation),
      newSplitId,
      newTileId,
      newTabId,
      ratio,
    );
    if (!result) return null;
    tree = result.tree;
    // 新タイルは分割元の分割前サイズより物理的に小さくなるため、分割元の現在サイズを
    // そのまま渡さずwebview側の実測cols/rowsが届くまでPTY起動を保留する
    spawnSessionPending(
      newTabId,
      undefined,
      cwd ?? opts.getNewTabCwd?.() ?? actualCwdOf(target.activeTabId),
    );
    focusedTileId = newTileId;
    // ズーム中のtileを分割した場合、新しいtileが隠れたままになってしまうため自動でズーム解除する
    // （tmuxのresize-pane -Zも同様に、ペイン数が変わる操作でズームを解除する）
    if (zoomedTileId === tileId) zoomedTileId = null;
    markDirty();
    return { tileId: newTileId, tabId: newTabId };
  }

  /** commandを渡すと、対話シェルの代わりにそのコマンドを実行するタブになる（respawnTabのcommandと同じ） */
  function newTab(
    tileId: TileId,
    shellOverride?: string,
    cwd?: string,
    command?: string,
  ): TabId | null {
    const target = findNode(tree, tileId);
    if (!target || target.kind !== "leaf") return null;
    const newTabId = genTabId();
    const result = addTabToTile(tree, tileId, newTabId);
    if (!result) return null;
    tree = result;
    // 同じタイルの既存タブのサイズは流用せず、実測が届くまで起動を保留する。タブが2つに
    // なるとタブバーが出て行数が減るなど、追加後のタイルの内寸は追加前と一致するとは限らない
    const tabCwd = cwd ?? opts.getNewTabCwd?.() ?? actualCwdOf(target.activeTabId);
    spawnSessionPending(newTabId, shellOverride, tabCwd, command);
    markDirty();
    return newTabId;
  }

  /**
   * フォーカス中タイルのアクティブタブのcwd・サイズを返す（popup.ts側でopenPopup時のcwd/サイズ
   * 継承に使う。split-tile/newTabと同じ方針）。フォーカス中タイルが存在しない場合はundefined
   */
  function getFocusedTabSnapshot(): { cols: number; rows: number; cwd?: string } | undefined {
    const focusedLeaf = findNode(tree, focusedTileId);
    const activeTabId = focusedLeaf?.kind === "leaf" ? focusedLeaf.activeTabId : undefined;
    if (activeTabId === undefined) return undefined;
    const size = sizeByTabId.get(activeTabId) ?? { cols: opts.initialCols, rows: opts.initialRows };
    return { cols: size.cols, rows: size.rows, cwd: actualCwdOf(activeTabId) };
  }

  /**
   * フォーカス中タイルのアクティブタブの起動シェルコマンド（例: "wsl.exe -d NixOS"）。
   * ワークツリー紐づけの入力欄へ打たれたLinuxパスをUNC形式へ直す判定に使う（board-worktree.ts）
   */
  function getFocusedTabShell(): string | undefined {
    const focusedLeaf = findNode(tree, focusedTileId);
    if (focusedLeaf?.kind !== "leaf") return undefined;
    return shellByTabId.get(focusedLeaf.activeTabId);
  }

  /**
   * popup.ts側から昇格（promote）されたTerminalSessionを、フォーカス中タイルへ通常タブとして
   * 編入する（ADR 0006）。PTYセッションは作り直さない（callback配線だけこのBoard用へ差し替える）。
   * 昇格先は常に呼び出し時点のフォーカス中タイル（タイル選択UIは作らない方針、旧promotePopupと同じ）
   */
  function adoptTab(tabId: TabId, session: TerminalSession, meta: AdoptTabMeta): boolean {
    const result = addTabToTile(tree, focusedTileId, tabId);
    if (!result) return false;
    tree = result;
    session.setCallbacks({
      onOutput: () => opts.onDirty(),
      onExit: (code) => handleTabProcessExit(tabId, code),
      onPwdChanged: (cwd) => setTabVar(tabId, "cwd", cwd),
      onBell: () => opts.onBell?.(tabId),
      onRunningCommandChanged: (command) => setRunningCommand(tabId, command),
    });
    sessions.set(tabId, session);
    const running = session.getRunningCommand();
    if (running !== null) runningCommandByTabId.set(tabId, running);
    sizeByTabId.set(tabId, { cols: meta.cols, rows: meta.rows });
    shellByTabId.set(tabId, meta.shell);
    if (meta.vars) tabVars.set(tabId, new Map(Object.entries(meta.vars)));
    markDirty();
    return true;
  }

  function newBrowserTab(tileId: TileId, url: string): TabId | null {
    const target = findNode(tree, tileId);
    if (!target || target.kind !== "leaf") return null;
    const newTabId = genTabId();
    const result = addTabToTile(tree, tileId, newTabId);
    if (!result) return null;
    tree = result;
    browserTabs.set(newTabId, { url });
    markDirty();
    return newTabId;
  }

  // webview側で起きた遷移をbun側の状態へ追従させるためのセッター。webviewの実表示には影響しない
  function setBrowserTabUrl(tabId: TabId, url: string): boolean {
    const current = browserTabs.get(tabId);
    if (!current) return false;
    // 初回ロードやBoard切替後の作り直しでもdid-navigateは同じURLで届くので、変化が無ければ再描画させない
    if (current.url === url) return true;
    browserTabs.set(tabId, { url });
    markDirty();
    return true;
  }

  function switchTab(tileId: TileId, tabId: TabId): boolean {
    const result = switchActiveTab(tree, tileId, tabId);
    if (!result) return false;
    tree = result;
    markDirty();
    return true;
  }

  /** leaf内でアクティブタブをdelta方向へ巡回移動する。タイルが無い・タブが1枚だけならfalse */
  function cycleTab(tileId: TileId, delta: 1 | -1): boolean {
    const leaf = findNode(tree, tileId);
    if (!leaf || leaf.kind !== "leaf" || leaf.tabIds.length < 2) return false;
    return switchTab(tileId, nextTabId(leaf, delta));
  }

  // ドラッグ&ドロップによるタブのタイル間移動。PTYセッション自体はtabId単位で管理しており
  // tileIdに紐づかないため、moveTabToTileが返すtree（木構造）だけ差し替えればよい
  function moveTab(fromTileId: TileId, tabId: TabId, toTileId: TileId): boolean {
    const result = moveTabToTile(tree, fromTileId, tabId, toTileId);
    if (!result) return false;
    tree = result.tree;
    if (result.removedTileId) {
      tileNames.delete(result.removedTileId);
      if (zoomedTileId === result.removedTileId) zoomedTileId = null;
    }
    focusedTileId = toTileId;
    markDirty();
    return true;
  }

  // タブをタイルの端へドロップしての画面分割。新しいタイルへ入るのは既存タブなので、
  // moveTabと同じくtree（木構造）の差し替えだけで済む（PTYの起動は要らない）
  function moveTabToSplit(
    fromTileId: TileId,
    tabId: TabId,
    targetTileId: TileId,
    orientation: SplitOrientation,
    placement: SplitPlacement,
  ): boolean {
    const result = moveTabToNewSplit(
      tree,
      fromTileId,
      tabId,
      { tileId: targetTileId, direction: toFlexDirection(orientation), placement },
      { splitId: genTileId(), tileId: genTileId() },
    );
    if (!result) return false;
    tree = result.tree;
    if (result.removedTileId) {
      tileNames.delete(result.removedTileId);
      if (zoomedTileId === result.removedTileId) zoomedTileId = null;
    }
    // 分割で増えたタイルが隠れたままにならないよう、splitTileと同じくズームを解除する
    if (zoomedTileId === targetTileId) zoomedTileId = null;
    focusedTileId = result.newTileId;
    markDirty();
    return true;
  }

  // タイルに複数タブがあればアクティブタブだけ閉じる。最後の1タブだった場合はタイルごと閉じる
  // （そのタイルがBoard最後の1枚だった場合のみ、誤操作防止のため何もしない）
  function closeTab(tileId: TileId, tabId: TabId): boolean {
    const result = closeTabInTile(tree, tileId, tabId);
    if (!result || result.tree === null) return false;
    applyCloseResult(result.tree, [result.closedTabId], result.tileClosed ? tileId : undefined);
    return true;
  }

  function focusTileById(tileId: TileId): boolean {
    if (!findNode(tree, tileId)) return false;
    focusedTileId = tileId;
    // ズーム中に別tileへフォーカスを移した場合、ズーム中の画面には移動先が見えず操作できないため
    // 自動でズーム解除する（tmuxのresize-pane -Zも、ズーム中にペインを切り替えると自動解除される）
    if (zoomedTileId && zoomedTileId !== tileId) zoomedTileId = null;
    markDirty();
    return true;
  }

  function focusDirectionFrom(direction: "up" | "down" | "left" | "right"): void {
    const next = focusNeighbor(tree, focusedTileId, direction);
    if (next) {
      focusedTileId = next;
      if (zoomedTileId && zoomedTileId !== next) zoomedTileId = null;
      markDirty();
    }
  }

  /**
   * ズーム表示の切り替え（tmuxのresize-pane -Z相当）。tileIdはleafである必要がある
   * （splitのidを渡すと、reconcile側の「対象を含まない枝を隠す」ロジックが両側とも除外扱いになり
   * 表示が壊れるため）。leafでない・存在しない場合はnull、それ以外はトグル後の状態を返す
   */
  function toggleZoomTile(tileId: TileId): boolean | null {
    const target = findNode(tree, tileId);
    if (!target || target.kind !== "leaf") return null;
    zoomedTileId = zoomedTileId === tileId ? null : tileId;
    autoZoomedTileId = null;
    markDirty();
    return zoomedTileId === tileId;
  }

  /**
   * フォーカスしている間だけタイルをズームするかを切り替える。今フォーカスしているタブなら
   * その場でズームを掛け外しする（次のフォーカス移動まで待たせない）。tabId不存在はfalse
   */
  function setTabAutoZoom(tabId: TabId, enabled: boolean): boolean {
    if (!hasAnyTab(tabId)) return false;
    if (enabled) autoZoomTabIds.add(tabId);
    else autoZoomTabIds.delete(tabId);
    if (tabId === focusedActiveTabId()) {
      if (enabled && zoomedTileId === null) {
        zoomedTileId = focusedTileId;
        autoZoomedTileId = focusedTileId;
      } else if (!enabled && autoZoomedTileId !== null) {
        if (zoomedTileId === autoZoomedTileId) zoomedTileId = null;
        autoZoomedTileId = null;
      }
    }
    markDirty();
    return true;
  }

  function resizeSplitById(splitId: TileId, ratio: number): void {
    tree = resizeSplit(tree, splitId, ratio);
    markDirty();
  }

  // niwa.tile.resize向け（tmuxのresize-pane相当）。指定tileIdから見てdirection方向の軸に
  // 一致する祖先splitが無い場合はfalse（例: 単一tileのBoardや、上下splitしか無いtileを
  // left/rightへリサイズしようとした場合）
  function resizeTileInDirection(
    tileId: TileId,
    direction: "up" | "down" | "left" | "right",
    delta: number,
  ): boolean {
    const newTree = resizeInDirection(tree, tileId, direction, delta);
    if (!newTree) return false;
    tree = newTree;
    markDirty();
    return true;
  }

  // niwa.tab.respawn向け（tmuxのrespawn-pane -k相当。動作中でも常に強制終了して再起動する）。
  // tabIdが存在しない・browserタブの場合はfalse
  function respawnTab(
    tabId: TabId,
    shellOverride?: string,
    cwd?: string,
    command?: string,
  ): boolean {
    if (browserTabs.has(tabId)) return false;
    // PTY起動待ち（spawnSessionPending）のタブへのrespawnは、保留中のパラメータを
    // 上書きするだけにとどめる。実際の起動はhandleResizeでの実測cols/rows到達を待つ
    // （niwa.tile.split直後にniwa.tab.respawnでcommandを渡すconfig.tsパターンでは、
    // 対象タブがまだsessionsに登録されていない）
    const pending = pendingSpawnByTabId.get(tabId);
    if (pending) {
      pendingSpawnByTabId.set(tabId, {
        shellOverride: shellOverride ?? pending.shellOverride,
        cwd: cwd ?? pending.cwd,
        command,
      });
      if (shellOverride !== undefined) shellByTabId.set(tabId, shellOverride);
      markDirty();
      return true;
    }
    if (!sessions.has(tabId)) return false;
    const size = sizeByTabId.get(tabId) ?? { cols: opts.initialCols, rows: opts.initialRows };
    const resolvedCwd = cwd ?? actualCwdOf(tabId);
    sessions.get(tabId)?.dispose();
    sessions.delete(tabId);
    exitedTabs.delete(tabId);
    runningCommandByTabId.delete(tabId);
    spawnSession(tabId, size.cols, size.rows, shellOverride, resolvedCwd, command);
    markDirty();
    return true;
  }

  function handleInput(tabId: TabId, data: string): void {
    if (exitedTabs.has(tabId)) {
      closeExitedTab(tabId);
      return;
    }
    const pending = pendingSpawnByTabId.get(tabId);
    if (pending) {
      pending.queuedInput = (pending.queuedInput ?? "") + data;
      return;
    }
    sessions.get(tabId)?.write(data);
  }

  /**
   * タブ作成直後に流し込むコマンド（layoutsプリセットのcommand）を送る。PTY起動待ち
   * （spawnSessionPending）のタブでは保留キューへ積み、実測cols/rows到達時に
   * 起動と続けて流す。handleInputはsessions未登録のタブでは黙って捨てるため、
   * splitTile直後のタブ（新タイルのプレースホルダーは常に起動保留中）へは届かない
   * （respawnTabで先に塞いだのと同じ穴）。tabIdが存在しない場合はfalseを返す
   */
  function sendInitialCommand(tabId: TabId, command: string): boolean {
    const pending = pendingSpawnByTabId.get(tabId);
    if (pending) {
      (pending.initialCommands ??= []).push(command);
      return true;
    }
    const session = sessions.get(tabId);
    if (!session) return false;
    session.runCommandWhenReady(command);
    return true;
  }

  /**
   * 前回の終了時に実行中だったコマンドを打ち直す（打ち直すと判定済みのもの）。sendInitialCommandとの違いは、
   * PTY起動を保留している間も実行中のコマンドとして保存され続けること。表示されないまま終了しても
   * 次回の打ち直しの対象から外れない。tabIdが存在しない場合はfalseを返す
   */
  function sendResumeCommand(tabId: TabId, command: string): boolean {
    const pending = pendingSpawnByTabId.get(tabId);
    if (pending) {
      pending.resumeCommand = command;
      pending.resumeApproved = true;
      return true;
    }
    const session = sessions.get(tabId);
    if (!session) return false;
    session.runCommandWhenReady(command);
    return true;
  }

  function handlePaste(tabId: TabId, data: string): void {
    if (exitedTabs.has(tabId)) return;
    sessions.get(tabId)?.paste(data);
  }

  function handleMouseEvent(tabId: TabId, ev: MouseEventInput): void {
    if (exitedTabs.has(tabId)) return;
    sessions.get(tabId)?.mouseEvent(ev);
  }

  // コピーモードはPTYを経由しないため、handleScrollと同じくonDirty()で再描画を促す必要がある
  function enterCopyMode(tabId: TabId, selection?: CopyModeInitialSelection): void {
    const session = sessions.get(tabId);
    if (!session) return;
    session.enterCopyMode(selection);
    markDirty();
  }

  /** コピーモード中のキー。コピーモードでない・未割当のキーならfalseを返す */
  function handleCopyModeKey(tabId: TabId, press: CopyModeKeyPress): boolean {
    const session = sessions.get(tabId);
    if (!session?.handleCopyModeKey(press)) return false;
    markDirty();
    return true;
  }

  // スクロールはPTYを経由しないため、input/pasteと違いonOutput→onDirtyの連鎖が起きない。
  // 呼び出し側で明示的にonDirty()し再描画をスケジュールする必要がある
  function handleScroll(tabId: TabId, deltaLines: number): void {
    if (!sessions.has(tabId)) return;
    sessions.get(tabId)?.scroll(deltaLines);
    markDirty();
  }

  function handleScrollToTop(tabId: TabId): void {
    if (!sessions.has(tabId)) return;
    sessions.get(tabId)?.scrollToTop();
    markDirty();
  }

  function handleScrollToBottom(tabId: TabId): void {
    if (!sessions.has(tabId)) return;
    sessions.get(tabId)?.scrollToBottom();
    markDirty();
  }

  function handleJumpPrompt(tabId: TabId, direction: "up" | "down"): void {
    if (!sessions.get(tabId)?.jumpPrompt(direction)) return;
    markDirty();
  }

  function handleResize(
    tabId: TabId,
    cols: number,
    rows: number,
    cellWidthPx: number,
    cellHeightPx: number,
  ): void {
    const pending = pendingSpawnByTabId.get(tabId);
    if (pending) {
      pendingSpawnByTabId.delete(tabId);
      spawnSession(tabId, cols, rows, pending.shellOverride, pending.cwd, pending.command);
      // 生成時はcols/rowsしか渡らないため、セルの実寸はここで伝える（マウスレポートの座標変換に必要）
      sessions.get(tabId)?.setCellSize(cellWidthPx, cellHeightPx);
      if (pending.queuedInput !== undefined) sessions.get(tabId)?.write(pending.queuedInput);
      // 起動を待たせていた間に積まれたコマンド（layoutsプリセットのcommand）をここで流す。
      // 起動直後のシェルは入力を取りこぼすため、runCommandWhenReadyで準備完了を待たせる
      for (const command of pending.initialCommands ?? []) {
        sessions.get(tabId)?.runCommandWhenReady(command);
      }
      const resume =
        pending.resumeCommand === undefined
          ? null
          : pending.resumeApproved
            ? pending.resumeCommand
            : (opts.resolveResumeCommand?.(pending.resumeCommand) ?? null);
      if (resume !== null) sessions.get(tabId)?.runCommandWhenReady(resume);
      markDirty();
      return;
    }
    const session = sessions.get(tabId);
    if (!session) return;
    if (session.resize(cols, rows, cellWidthPx, cellHeightPx)) {
      sizeByTabId.set(tabId, { cols, rows });
      markDirty();
    }
  }

  function snapshot(): BoardRenderState {
    const tabs: Record<TabId, TabRenderState> = {};
    for (const [tabId, session] of sessions) {
      tabs[tabId] = session.renderState();
    }
    // PTY起動保留中でも.term要素を生成させ、ResizeObserverによる実測cols/rows到達
    // （handleResize）を発火させる必要があるため、空のterminal renderStateを返す
    for (const tabId of pendingSpawnByTabId.keys()) {
      tabs[tabId] = {
        kind: "terminal",
        html: "",
        paletteCss: null,
        cursorX: 0,
        cursorY: 0,
        cursorVisible: false,
        cursorShape: "block",
        viewportPinned: true,
        viewportOffset: 0,
        mouseTracking: false,
        mouseAnyMotion: false,
        mouseShape: "text",
        renderHeld: false,
        copyMode: null,
        kittyPlacements: [],
        kittyImages: [],
      };
    }
    for (const [tabId, state] of browserTabs) {
      tabs[tabId] = { kind: "browser", url: state.url };
    }
    return {
      layout: tree,
      focusedTileId,
      tabs,
      tabNames: Object.fromEntries(tabNames),
      tileNames: Object.fromEntries(tileNames),
      zoomedTileId,
      autoZoomTabIds: [...autoZoomTabIds],
      bellTabIds: [...tabVars].filter(([, vars]) => vars.get(BELL_TAB_VAR)).map(([tabId]) => tabId),
    };
  }

  /** サイドバー一覧用の軽量な参照。PTY内容のrenderStateは計算しない */
  function listTabNames(): Record<TabId, string> {
    return Object.fromEntries(tabNames);
  }

  /** サイドバー一覧用の軽量な参照。PTY内容のrenderStateは計算しない */
  function listTileNames(): Record<TileId, string> {
    return Object.fromEntries(tileNames);
  }

  /** 一覧（niwa list）用の軽量な参照。PTY内容のrenderStateは計算しない */
  function listTabKinds(): Record<TabId, TabKindEntry> {
    const result: Record<TabId, TabKindEntry> = {};
    for (const tabId of new Set([...sessions.keys(), ...pendingSpawnByTabId.keys()])) {
      result[tabId] = { kind: "terminal", exited: exitedTabs.has(tabId) };
    }
    for (const [tabId, state] of browserTabs) {
      result[tabId] = { kind: "browser", url: state.url };
    }
    return result;
  }

  /** 永続化用の軽量スナップショット（PTY内容は含まない）。terminal/browser問わず全タブの現在状態を返す */
  function getPersistableTabs(): Record<TabId, PersistedTab> {
    const result: Record<TabId, PersistedTab> = {};
    for (const tabId of new Set([...sessions.keys(), ...pendingSpawnByTabId.keys()])) {
      const tab: PersistedTerminalTab = { kind: "terminal" };
      const shell = shellByTabId.get(tabId);
      if (shell !== undefined) tab.shell = shell;
      // 一度も表示されず起動を保留したままのタブ（裏のBoard）は、前回から持ち越した分を
      // 保存し直す。落とすと、表示しないまま終了しただけで打ち直す対象が消える
      const running =
        runningCommandByTabId.get(tabId) ?? pendingSpawnByTabId.get(tabId)?.resumeCommand;
      if (running !== undefined) tab.runningCommand = running;
      const layoutSlot = layoutSlotByTabId.get(tabId);
      if (layoutSlot !== undefined) tab.layoutSlot = layoutSlot;
      const name = tabNames.get(tabId);
      if (name !== undefined) tab.name = name;
      const vars = tabVars.get(tabId);
      if (vars && vars.size > 0) tab.vars = Object.fromEntries(vars);
      if (autoZoomTabIds.has(tabId)) tab.autoZoom = true;
      result[tabId] = tab;
    }
    for (const [tabId, state] of browserTabs) {
      const tab: PersistedBrowserTab = { kind: "browser", url: state.url };
      const name = tabNames.get(tabId);
      if (name !== undefined) tab.name = name;
      const vars = tabVars.get(tabId);
      if (vars && vars.size > 0) tab.vars = Object.fromEntries(vars);
      if (autoZoomTabIds.has(tabId)) tab.autoZoom = true;
      result[tabId] = tab;
    }
    return result;
  }

  /** workspace-managerがtileId/tabIdの所属先を判定するための軽量な参照。renderStateは計算しない */
  function getLayout(): TileNode {
    return tree;
  }

  function getFocusedTileId(): TileId {
    return focusedTileId;
  }

  /**
   * このBoardが表示されている間、画面に出ているタブ（各タイルのアクティブタブ）。
   * ズーム中は他のタイルが隠れるため、そのタイルのアクティブタブ1件だけになる
   */
  function listVisibleTabIds(): TabId[] {
    const leaves = listLeaves(tree);
    const visible = zoomedTileId ? leaves.filter((leaf) => leaf.id === zoomedTileId) : leaves;
    return visible.map((leaf) => leaf.activeTabId);
  }

  /**
   * ベルのマークを消す。「画面に出ているタブは既読」として描画の直前に呼ばれるため、
   * setTabVarと違いonDirtyを呼ばない（呼ぶと描画がさらに描画を呼び続ける）
   */
  function clearBell(tabId: TabId): boolean {
    return tabVars.get(tabId)?.delete(BELL_TAB_VAR) ?? false;
  }

  /** 一覧（niwa list）用の軽量な参照 */
  function listAutoZoomTabIds(): TabId[] {
    return [...autoZoomTabIds];
  }

  /** サイドバー一覧用の軽量な参照。ズーム中でなければnull */
  function getZoomedTileId(): TileId | null {
    return zoomedTileId;
  }

  function hasTab(tabId: TabId): boolean {
    return sessions.has(tabId) || pendingSpawnByTabId.has(tabId);
  }

  function hasBrowserTab(tabId: TabId): boolean {
    return browserTabs.has(tabId);
  }

  /** 種別（terminal/browser）を問わずtabIdの所属tileIdを返す。不存在はnull */
  function findTileIdForTab(tabId: TabId): TileId | null {
    return listLeaves(tree).find((leaf) => leaf.tabIds.includes(tabId))?.id ?? null;
  }

  /** 対象タブの画面内容をプレーンテキストで取り出す。tabId不存在時はnull */
  function getTabText(tabId: TabId, opts?: CaptureOptions): string | null {
    // 実測サイズの到着待ちでPTYがまだ無いタブは、何も表示していない画面として扱う
    if (pendingSpawnByTabId.has(tabId)) return "";
    return sessions.get(tabId)?.dumpText(opts) ?? null;
  }

  /** 実測cols/rowsの到着待ちでPTYを起動していないタブ */
  function listPendingSpawnTabIds(): TabId[] {
    return [...pendingSpawnByTabId.keys()];
  }

  /** terminalセッション・ブラウザタブいずれとしても存在しないtabIdはfalse */
  function hasAnyTab(tabId: TabId): boolean {
    return hasTab(tabId) || hasBrowserTab(tabId);
  }

  function setTabVar(tabId: TabId, key: string, value: string): boolean {
    if (!hasAnyTab(tabId)) return false;
    let vars = tabVars.get(tabId);
    if (!vars) {
      vars = new Map();
      tabVars.set(tabId, vars);
    }
    vars.set(key, value);
    markDirty();
    return true;
  }

  /** タブ変数をすべて消す。レイアウトの"empty"適用のように、タブを素の状態へ戻す操作向け */
  function clearTabVars(tabId: TabId): boolean {
    if (!hasAnyTab(tabId)) return false;
    tabVars.delete(tabId);
    markDirty();
    return true;
  }

  function getTabVar(tabId: TabId, key: string): GetTabVarResult {
    if (!hasAnyTab(tabId)) return { found: false, reason: "tab-not-found" };
    const value = tabVars.get(tabId)?.get(key);
    return value === undefined ? { found: false, reason: "not-set" } : { found: true, value };
  }

  /** tabId不存在はnull。存在するが未設定は空オブジェクト */
  function listTabVars(tabId: TabId): Record<string, string> | null {
    if (!hasAnyTab(tabId)) return null;
    const vars = tabVars.get(tabId);
    return vars ? Object.fromEntries(vars) : {};
  }

  /** レイアウトプリセットのどのタブ定義から作ったかを記録する（layout-apply.tsのslotPath） */
  function setTabLayoutSlot(tabId: TabId, slot: string): boolean {
    if (!hasTab(tabId)) return false;
    layoutSlotByTabId.set(tabId, slot);
    return true;
  }

  /** 空文字列（trim後）を渡すとデフォルトの連番ラベルへ戻す */
  function setTabName(tabId: TabId, name: string): boolean {
    if (!hasAnyTab(tabId)) return false;
    if (name.trim() === "") {
      tabNames.delete(tabId);
    } else {
      tabNames.set(tabId, name);
    }
    markDirty();
    return true;
  }

  /** 空文字列（trim後）を渡すとデフォルトの連番ラベルへ戻す */
  function setTileName(tileId: TileId, name: string): boolean {
    if (!findNode(tree, tileId)) return false;
    if (name.trim() === "") {
      tileNames.delete(tileId);
    } else {
      tileNames.set(tileId, name);
    }
    markDirty();
    return true;
  }

  /**
   * 「最後のタブが閉じた」通知の宛先を差し替える。Boardごと別ワークスペースへ移した際に、
   * 移動先のWorkspaceが自分のhandleBoardEmptiedへ張り直すために使う（workspace.tsのadoptBoard）
   */
  function setOnAllTabsClosed(handler: () => void): void {
    onAllTabsClosed = handler;
  }

  /**
   * 起動済みの全タブのスクロールバック保持行数を差し替える（設定ファイルのホットリロード用）。
   * 起動を保留中のタブはPTY起動時にgetMaxScrollbackから最新値を読むため対象外でよい
   */
  function applyMaxScrollback(lines: number): void {
    for (const session of sessions.values()) session.setMaxScrollback(lines);
  }

  function dispose(): void {
    for (const session of sessions.values()) session.dispose();
    sessions.clear();
    browserTabs.clear();
    tabVars.clear();
    tabNames.clear();
    tileNames.clear();
    autoZoomTabIds.clear();
    runningCommandByTabId.clear();
    layoutSlotByTabId.clear();
  }

  return {
    splitTile: splitTileById,
    newTab,
    newBrowserTab,
    setBrowserTabUrl,
    getFocusedTabSnapshot,
    getFocusedTabShell,
    adoptTab,
    switchTab,
    cycleTab,
    moveTab,
    moveTabToSplit,
    closeTab,
    focusTile: focusTileById,
    focusDirection: focusDirectionFrom,
    toggleZoomTile,
    setTabAutoZoom,
    resizeSplit: resizeSplitById,
    resizeTileInDirection,
    respawnTab,
    handleInput,
    sendInitialCommand,
    sendResumeCommand,
    handleMouseEvent,
    enterCopyMode,
    handleCopyModeKey,
    handlePaste,
    handleResize,
    handleScroll,
    handleScrollToTop,
    handleScrollToBottom,
    handleJumpPrompt,
    snapshot,
    getLayout,
    getFocusedTileId,
    getZoomedTileId,
    listAutoZoomTabIds,
    listVisibleTabIds,
    clearBell,
    hasTab,
    hasBrowserTab,
    findTileIdForTab,
    getTabText,
    listPendingSpawnTabIds,
    setTabVar,
    clearTabVars,
    getTabVar,
    listTabVars,
    setTabName,
    setTileName,
    setTabLayoutSlot,
    listTabNames,
    listTileNames,
    listTabKinds,
    getPersistableTabs,
    setOnAllTabsClosed,
    applyMaxScrollback,
    dispose,
  };
}

export type Board = ReturnType<typeof createBoard>;
