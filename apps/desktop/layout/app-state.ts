// アプリのレイアウト（Workspace・Board・Tile・Tab）の状態。モデルはコアのWorkspaceManagerが持ち、
// ここは端末セッションの作り方を渡し、描画に要る形（`LayoutView`）をsignalで配る。

import { signal } from "nsh";
import type { PersistedState } from "../../../src/core/persistence";
import type { PopupCaptureFiles, PopupRenderState } from "../../../src/core/popup";
import type { CreateTerminalSession } from "../../../src/core/terminal-session";
import type { TabId, TileId, TileNode } from "../../../src/core/tile-layout";
import {
  createWorkspaceManager,
  type AppRenderState,
  type PendingSpawnLayout,
  type WorkspaceManager,
  type WorkspaceManagerOptions,
} from "../../../src/core/workspace-manager";
import { hostPlatform } from "../host-platform";
import { createNshSession, type NshTerminalRenderState } from "../terminal/session";

/** 描画に要る分だけを抜き出したもの。出力のたびには変わらないので、これが変わったときだけ描き直す */
export interface LayoutView {
  layout: TileNode | null;
  focusedTileId: TileId | null;
  zoomedTileId: TileId | null;
  tabNames: Record<TabId, string>;
  /** ベルが鳴ったまま見ていないタブ */
  bellTabIds: TabId[];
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
}

function toView(state: AppRenderState): LayoutView {
  const board = state.workspace.board;
  const browserUrls: Record<TabId, string> = {};
  const sessionIds: Record<TabId, number | null> = {};
  for (const [tabId, tab] of Object.entries(board?.tabs ?? {})) {
    if ((tab as { kind?: string }).kind === "browser") {
      browserUrls[tabId] = (tab as { url: string }).url;
      continue;
    }
    const id = (tab as Partial<NshTerminalRenderState>).sessionId;
    sessionIds[tabId] = typeof id === "number" ? id : null;
  }
  return {
    layout: board?.layout ?? null,
    focusedTileId: board?.focusedTileId ?? null,
    zoomedTileId: board?.zoomedTileId ?? null,
    tabNames: board?.tabNames ?? {},
    bellTabIds: board?.bellTabIds ?? [],
    autoZoomTabIds: board?.autoZoomTabIds ?? [],
    popup: state.workspace.popup,
    browserUrls,
    sessionIds,
    pending: state.pendingSpawnLayouts,
  };
}

export interface AppState {
  manager: WorkspaceManager;
  view: () => LayoutView;
  /** 描き直す（ウィンドウにフォーカスが戻ったときなど、モデルの外の変化を拾う） */
  refresh(): void;
  /** モデルが変わるたびに増える（描画に出ない変化、タブのcwdなども含む）。ステータスバーの評価し直しに使う */
  revision: () => number;
  dispose(): void;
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
  /** ウィンドウにフォーカスがあるか。あるあいだは画面に出ているタブのベルの印を既読として消す */
  isWindowFocused?: () => boolean;
}

export function createAppState(options: AppStateOptions): AppState {
  let scheduled = false;
  const revision = signal(0);
  let disposed = false;
  const view = signal<LayoutView>(
    {
      layout: null,
      focusedTileId: null,
      zoomedTileId: null,
      tabNames: {},
      bellTabIds: [],
      autoZoomTabIds: [],
      popup: null,
      browserUrls: {},
      sessionIds: {},
      pending: [],
    },
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );

  // 出力のたびに呼ばれるので、まとめて1回だけ組み立て直す
  function scheduleRefresh(): void {
    // 閉じた後のPTYの終了などで呼ばれても、片付けたモデルには触らない
    if (disposed) return;
    schedulePersist();
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (disposed) return;
      // 描き直すたびに拾うことで、タブ・Board・ワークスペースの切り替えのどれでも取りこぼさない
      if (options.isWindowFocused?.()) manager.clearBellOnVisibleTabs();
      view.set(toView(manager.snapshot()));
      revision.update((n) => n + 1);
    });
  }

  // 保存は500msでまとめる（分割の比率のドラッグなどで書き込みが続かないように）
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  function persistNow(): void {
    if (persistTimer !== null) clearTimeout(persistTimer);
    persistTimer = null;
    try {
      options.persist?.(manager.serializeForPersistence());
    } catch (err) {
      console.error(`[layout] 状態を保存できませんでした: ${String(err)}`);
    }
  }
  function schedulePersist(): void {
    if (!options.persist || persistTimer !== null) return;
    persistTimer = setTimeout(persistNow, 500);
  }

  const manager = createWorkspaceManager({
    initialCols: 80,
    initialRows: 24,
    onDirty: scheduleRefresh,
    restoreFrom: options.restoreFrom ?? null,
    onAllWorkspacesClosed: options.onAllWorkspacesClosed,
    ...options.configured,
    popupCaptureFiles: options.popupCaptureFiles,
    createSession: options.createSession ?? ((opts) => createNshSession(opts)),
    platform: hostPlatform(),
  });
  view.set(toView(manager.snapshot()));

  return {
    manager,
    view,
    refresh: scheduleRefresh,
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
