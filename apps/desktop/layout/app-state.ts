// アプリのレイアウト（Window・Workspace・Board・Tile・Tab）を描くための状態の形。モデルはサーバーが持ち、
// server/remote-app-state.tsが届いた状態からウィンドウごとに描画に要る形（`LayoutView`）を作る。

import type { PopupRenderState } from "../../../packages/core/popup";
import type { TabId, TileId, TileNode } from "../../../packages/core/tile-layout";
import type { WindowId } from "../../../packages/core/window-manager";
import type {
  AppRenderState,
  PendingSpawnLayout,
  WorkspaceListEntry,
} from "../../../packages/core/workspace-manager";
import type { GuiWindowManager, GuiWorkspaceManager } from "./gui-manager";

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
  sessionIdOf: (tab: unknown) => number | null,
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

/**
 * アプリ全体、またはウィンドウ1枚の状態。アプリ全体のもの（createRemoteAppStateの返り値）は、managerが
 * idで持ち主のウィンドウへ振り分けるWindowManagerで、viewはフォーカス中のウィンドウのもの
 */
export interface AppState {
  manager: GuiWorkspaceManager;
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
  /** 開いているウィンドウ。先頭がメインウィンドウ（状態を保存する方） */
  windows: () => WindowId[];
  /** ウィンドウ1枚の状態。BoardViewへ渡す */
  forWindow(windowId: WindowId): AppState;
  /** フォーカスがOSウィンドウ`windowId`へ移った（id省略時の操作対象がこのウィンドウになる） */
  focusWindow(windowId: WindowId): void;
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
