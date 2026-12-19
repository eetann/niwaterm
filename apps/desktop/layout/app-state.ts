// アプリのレイアウト（Window・Workspace・Board・Tile・Tab）の状態。モデルはコアのWindowManagerが持ち、
// ここは端末セッションの作り方を渡し、ウィンドウごとに描画に要る形（`LayoutView`）をsignalで配る。

import { signal, type Signal } from "nsh";
import type { PersistedState } from "../../../packages/core/persistence";
import type { PopupCaptureFiles, PopupRenderState } from "../../../packages/core/popup";
import type { CreateTerminalSession } from "../../../packages/core/terminal-session";
import type { TabId, TileId, TileNode } from "../../../packages/core/tile-layout";
import { createWindowManager, type WindowId } from "../../../packages/core/window-manager";
import type {
  AppRenderState,
  PendingSpawnLayout,
  WorkspaceListEntry,
  WorkspaceManager,
  WorkspaceManagerOptions,
} from "../../../packages/core/workspace-manager";
import { hostPlatform } from "../host-platform";
import type { GuiWindowManager, GuiWorkspaceManager } from "./gui-manager";
import { createNshSession, type NshTerminalRenderState } from "../terminal/session";

/** 描画に要る分だけを抜き出したもの。出力のたびには変わらないので、これが変わったときだけ描き直す */
export interface LayoutView {
  layout: TileNode | null;
  focusedTileId: TileId | null;
  zoomedTileId: TileId | null;
  tabNames: Record<TabId, string>;
  /** ベルが鳴ったまま見ていないタブ */
  bellTabIds: TabId[];
  /** プロセスが終わり、次のキー入力で閉じるのを待っているタブ。端末へは送らずアプリが受け取る */
  exitedTabIds: TabId[];
  /** フォーカスしたらズームするタブ */
  autoZoomTabIds: TabId[];
  /** ブラウザタブ（カスタムビューを含む）の、開いたときのURL */
  browserUrls: Record<TabId, string>;
  /** アクティブなワークスペースのポップアップ。開いていなければnull */
  popup: PopupRenderState | null;
  /** 端末セッションの番号。PTYの起動を待っている（大きさがまだ分からない）タブはnull */
  sessionIds: Record<TabId, number | null>;
  /** 表示していないBoardのうち、PTYの起動を待っているタブがあるもの。見えない所で大きさを測って起動させる */
  pending: PendingSpawnLayout[];
  /** サイドバーに並べる、このウィンドウの全ワークスペース（Boardとタブ変数まで） */
  workspaces: WorkspaceListEntry[];
  activeWorkspaceId: string;
}

/**
 * モデルの状態から描画に要る形を作る。`sessionIdOf`はタブの描画状態から描画部品が引く端末セッションの番号を
 * 出す（起動を待っている・複製がまだ無いならnull）
 */
export function toView(
  state: AppRenderState,
  sessionIdOf: (tab: unknown) => number | null = localSessionIdOf,
): LayoutView {
  const board = state.workspace.board;
  const browserUrls: Record<TabId, string> = {};
  const sessionIds: Record<TabId, number | null> = {};
  for (const [tabId, tab] of Object.entries(board?.tabs ?? {})) {
    if ((tab as { kind?: string }).kind === "browser") {
      browserUrls[tabId] = (tab as { url: string }).url;
      continue;
    }
    sessionIds[tabId] = sessionIdOf(tab);
  }
  return {
    layout: board?.layout ?? null,
    focusedTileId: board?.focusedTileId ?? null,
    zoomedTileId: board?.zoomedTileId ?? null,
    tabNames: board?.tabNames ?? {},
    bellTabIds: board?.bellTabIds ?? [],
    exitedTabIds: board?.exitedTabIds ?? [],
    autoZoomTabIds: board?.autoZoomTabIds ?? [],
    popup: state.workspace.popup,
    browserUrls,
    sessionIds,
    pending: state.pendingSpawnLayouts,
    workspaces: state.workspaces,
    activeWorkspaceId: state.activeWorkspaceId,
  };
}

function localSessionIdOf(tab: unknown): number | null {
  const id = (tab as Partial<NshTerminalRenderState>).sessionId;
  return typeof id === "number" ? id : null;
}

export type WindowManager = ReturnType<typeof createWindowManager>;

/**
 * アプリ全体、またはウィンドウ1枚の状態。アプリ全体のもの（createAppStateの返り値）は、managerが
 * idで持ち主のウィンドウへ振り分けるWindowManagerで、viewはフォーカス中のウィンドウのもの
 */
export interface AppState {
  manager: GuiWorkspaceManager;
  /** 手元で動かしているモデルそのもの。GUIがサーバーのクライアントのときはnull */
  local: WorkspaceManager | null;
  view: () => LayoutView;
  /** 描き直す（ウィンドウにフォーカスが戻ったときなど、モデルの外の変化を拾う） */
  refresh(): void;
  /** モデルが変わるたびに増える（描画に出ない変化、タブのcwdなども含む）。ステータスバーの評価し直しに使う */
  revision: () => number;
  dispose(): void;
}

/** アプリ全体の状態。ウィンドウの一覧と、ウィンドウごとの状態を持つ */
export interface AppStates extends AppState {
  manager: GuiWindowManager;
  /**
   * 手元で動かしているモデルそのもの。GUIがサーバーのクライアントのときはnull。CLIの受け口・起動時レイアウト・
   * 設定のniwa APIのように、操作の答えを同期で受け取る部品が使う
   */
  local: WindowManager | null;
  /** 開いているウィンドウ。先頭がメインウィンドウ（状態を保存する方） */
  windows: () => WindowId[];
  /** ウィンドウ1枚の状態。BoardViewへ渡す */
  forWindow(windowId: WindowId): AppState;
  /** フォーカスがOSウィンドウ`windowId`へ移った（id省略時の操作対象がこのウィンドウになる） */
  focusWindow(windowId: WindowId): void;
}

export interface AppStateOptions {
  /** 設定から決まるもの（既定のシェル・cwd・Boardの名前の付け方など）。呼ばれたときの設定を引く */
  configured?: Pick<
    WorkspaceManagerOptions,
    | "getDefaultShell"
    | "getDefaultCwd"
    | "getNewTabCwd"
    | "getBoardNaming"
    | "getMaxScrollback"
    | "resolveResumeCommand"
    | "isWorktreeMissing"
    | "onBell"
  >;
  /** `popup open --capture-stdout`の標準出力を受け渡すファイル。省略時は受け取れない */
  popupCaptureFiles?: PopupCaptureFiles;
  /** 端末セッションの作り方。省略時はRust拡張のPTY（テストで差し替える） */
  createSession?: CreateTerminalSession;
  onAllWorkspacesClosed(): void;
  /** 前回の終了時の状態。無ければ新しいワークスペースで始める */
  restoreFrom?: PersistedState | null;
  /** 状態を保存する。省略時（前回の状態を読めなかったときなど）は保存しない */
  persist?: (state: PersistedState) => void;
  /** OSウィンドウにフォーカスがあるか。あるあいだは画面に出ているタブのベルの印を既読として消す */
  isWindowFocused?: (windowId: WindowId) => boolean;
}

export const EMPTY_VIEW: LayoutView = {
  layout: null,
  focusedTileId: null,
  zoomedTileId: null,
  tabNames: {},
  bellTabIds: [],
  exitedTabIds: [],
  autoZoomTabIds: [],
  popup: null,
  browserUrls: {},
  sessionIds: {},
  pending: [],
  workspaces: [],
  activeWorkspaceId: "",
};

export const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function createAppState(options: AppStateOptions): AppStates {
  const revision = signal(0);
  let disposed = false;
  const views = new Map<WindowId, Signal<LayoutView>>();
  const windows = signal<WindowId[]>([]);
  const focusedWindow = signal<WindowId>("");
  const forWindowCache = new Map<WindowId, AppState>();

  // 出力のたびに呼ばれるので、ウィンドウごとにまとめて1回だけ組み立て直す
  const dirty = new Set<WindowId>();
  let scheduled = false;
  function scheduleRefresh(windowId: WindowId): void {
    // 閉じた後のPTYの終了などで呼ばれても、片付けたモデルには触らない
    if (disposed) return;
    schedulePersist();
    dirty.add(windowId);
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (disposed) return;
      for (const id of dirty) refreshNow(id);
      dirty.clear();
      revision.update((n) => n + 1);
    });
  }
  /** `clearBells`はfalseにすると見えているタブのベルの印を消さない（作っている最中の1回目。呼び出し元の準備がまだ） */
  function refreshNow(windowId: WindowId, clearBells = true): void {
    const view = views.get(windowId);
    if (!view || !manager.hasWindow(windowId)) return;
    // 描き直すたびに拾うことで、タブ・Board・ワークスペースの切り替えのどれでも取りこぼさない
    if (clearBells && options.isWindowFocused?.(windowId))
      manager.managerOf(windowId).clearBellOnVisibleTabs();
    const snap = manager.snapshotOf(windowId);
    if (snap) view.set(toView(snap));
  }
  function refreshAll(): void {
    for (const id of views.keys()) scheduleRefresh(id);
  }

  // 保存は500msでまとめる（分割の比率のドラッグなどで書き込みが続かないように）
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  function persistNow(): void {
    if (persistTimer !== null) clearTimeout(persistTimer);
    persistTimer = null;
    try {
      // メインウィンドウを閉じた後は、一時ウィンドウの中身で上書きしない
      const state = manager.persistentState();
      if (state) options.persist?.(state);
    } catch (err) {
      console.error(`[layout] 状態を保存できませんでした: ${String(err)}`);
    }
  }
  function schedulePersist(): void {
    if (!options.persist || persistTimer !== null) return;
    persistTimer = setTimeout(persistNow, 500);
  }

  function addWindow(windowId: WindowId): void {
    if (views.has(windowId)) return;
    views.set(windowId, signal<LayoutView>(EMPTY_VIEW, { equals: sameJson }));
    windows.set([...windows(), windowId]);
  }

  const manager = createWindowManager({
    initialCols: 80,
    initialRows: 24,
    onDirty: scheduleRefresh,
    restoreFrom: options.restoreFrom ?? null,
    onWindowOpened: (windowId) => {
      addWindow(windowId);
      focusedWindow.set(windowId);
    },
    onWindowClosed: (windowId) => {
      views.delete(windowId);
      forWindowCache.delete(windowId);
      windows.set(windows().filter((id) => id !== windowId));
      focusedWindow.set(manager.getFocusedWindowId());
    },
    onAllWindowsClosed: options.onAllWorkspacesClosed,
    ...options.configured,
    popupCaptureFiles: options.popupCaptureFiles,
    createSession: options.createSession ?? ((opts) => createNshSession(opts)),
    platform: hostPlatform(),
  });
  addWindow(manager.mainWindowId);
  focusedWindow.set(manager.mainWindowId);
  refreshNow(manager.mainWindowId, false);

  function forWindow(windowId: WindowId): AppState {
    const cached = forWindowCache.get(windowId);
    if (cached) return cached;
    const state: AppState = {
      manager: manager.managerOf(windowId),
      local: manager.managerOf(windowId),
      view: () => views.get(windowId)?.() ?? EMPTY_VIEW,
      refresh: () => scheduleRefresh(windowId),
      revision,
      // ウィンドウを閉じるのはmanager.closeWindowで、アプリ全体の片付けはcreateAppStateの返り値が行う
      dispose: () => {},
    };
    forWindowCache.set(windowId, state);
    return state;
  }

  return {
    manager,
    local: manager,
    view: () => views.get(focusedWindow())?.() ?? EMPTY_VIEW,
    windows,
    forWindow,
    focusWindow(windowId) {
      manager.setFocusedWindow(windowId);
      focusedWindow.set(manager.getFocusedWindowId());
      scheduleRefresh(windowId);
    },
    refresh: refreshAll,
    revision,
    dispose() {
      if (disposed) return;
      // 終了の直前の変更も残す
      if (options.persist) persistNow();
      disposed = true;
      manager.dispose();
    },
  };
}
