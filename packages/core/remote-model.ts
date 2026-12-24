// サーバーから届いたモデルの状態（ウィンドウごとの`AppRenderState`）だけで、WorkspaceManagerの読む関数に
// 答える。GUIは手元にモデルを持たず、描画・キー割り当てがこれで状態を引く。
// 答え方は手元のWorkspaceManagerと揃える（Board一覧の骨格に載っているものから組み立てる）

import type { BoardStatusEntry } from "./workspace-manager";
import type { GetTabVarResult } from "./board";
import { listLeaves, type TabId, type TileId } from "./tile-layout";
import type { WindowId, WindowListEntry } from "./window-manager";
import type { AppRenderState, WorkspaceId, WorkspaceManager } from "./workspace-manager";

/** 状態だけで答えられる読む関数 */
export type ModelReader = Pick<
  WorkspaceManager,
  | "getFocusedTileId"
  | "getActiveTabId"
  | "getActiveWorkspaceId"
  | "snapshot"
  | "listWorkspaces"
  | "getBoardFocusedCwd"
  | "getBoardFocusedShell"
  | "listTabVars"
  | "getTabName"
  | "getTabVar"
  | "locateTab"
  | "locateBrowserTab"
  | "isTabVisible"
  | "getBoardPhase"
  | "getBoardWorktreePath"
>;

/** サーバーの`model.subscribe`・`model.changed`が届ける状態（apps/server/js/model.tsの`ModelSnapshot`と同じ形） */
export interface ModelSnapshot {
  focusedWindowId: WindowId;
  windows: Array<{ windowId: WindowId; state: AppRenderState | null }>;
}

interface PlacedBoard {
  workspaceId: WorkspaceId;
  board: BoardStatusEntry;
}

function boardsOf(state: AppRenderState): PlacedBoard[] {
  return state.workspaces.flatMap((w) =>
    w.boards.map((board) => ({ workspaceId: w.workspaceId, board })),
  );
}

/** タブ`tabId`を持つBoardとタイル */
function findTab(state: AppRenderState, tabId: TabId): (PlacedBoard & { tileId: TileId }) | null {
  for (const placed of boardsOf(state)) {
    const leaf = listLeaves(placed.board.layout).find((l) => l.tabIds.includes(tabId));
    if (leaf) return { ...placed, tileId: leaf.id };
  }
  return null;
}

function findBoard(state: AppRenderState, boardId: string): BoardStatusEntry | null {
  return boardsOf(state).find((p) => p.board.boardId === boardId)?.board ?? null;
}

/** ウィンドウ1枚の状態`state()`から答える。状態がまだ届いていなければ空のモデルとして答える */
export function createModelReader(state: () => AppRenderState | null): ModelReader {
  const emptyState: AppRenderState = {
    activeWorkspaceId: "",
    workspaceIds: [],
    workspace: { activeBoardId: null, boardIds: [], board: null, boards: [], popup: null },
    workspaces: [],
    pendingSpawnLayouts: [],
  };
  const now = () => state() ?? emptyState;
  return {
    getFocusedTileId: () => now().workspace.board?.focusedTileId ?? null,
    getActiveTabId(tileId) {
      for (const { board } of boardsOf(now())) {
        const leaf = listLeaves(board.layout).find((l) => l.id === tileId);
        if (leaf) return leaf.activeTabId;
      }
      return null;
    },
    getActiveWorkspaceId: () => now().activeWorkspaceId,
    snapshot: () => now(),
    listWorkspaces: () => now().workspaces,
    getBoardFocusedCwd: (boardId) => findBoard(now(), boardId)?.focusedCwd ?? undefined,
    getBoardFocusedShell: (boardId) => findBoard(now(), boardId)?.focusedShell ?? undefined,
    listTabVars(tabId) {
      const found = findTab(now(), tabId);
      return found ? { ...found.board.tabVars[tabId] } : null;
    },
    getTabName(tabId) {
      for (const { board } of boardsOf(now())) {
        const name = board.tabNames[tabId];
        if (name !== undefined) return name;
      }
      return null;
    },
    getTabVar(tabId, key): GetTabVarResult {
      const found = findTab(now(), tabId);
      if (!found) return { found: false, reason: "tab-not-found" };
      const value = found.board.tabVars[tabId]?.[key];
      return value === undefined ? { found: false, reason: "not-set" } : { found: true, value };
    },
    locateTab(tabId) {
      const found = findTab(now(), tabId);
      return found
        ? { workspaceId: found.workspaceId, boardId: found.board.boardId, tileId: found.tileId }
        : null;
    },
    locateBrowserTab(tabId) {
      const found = findTab(now(), tabId);
      if (found?.board.tabKinds[tabId]?.kind !== "browser") return null;
      return { workspaceId: found.workspaceId, boardId: found.board.boardId, tileId: found.tileId };
    },
    isTabVisible(tabId) {
      const board = now().workspace.board;
      if (!board) return false;
      const leaves = listLeaves(board.layout);
      const visible =
        board.zoomedTileId !== null ? leaves.filter((l) => l.id === board.zoomedTileId) : leaves;
      return visible.some((l) => l.activeTabId === tabId);
    },
    getBoardPhase: (boardId) => findBoard(now(), boardId)?.phase ?? null,
    getBoardWorktreePath: (boardId) => findBoard(now(), boardId)?.worktreePath ?? null,
  };
}

/** タブ`tabId`を持つウィンドウ */
export function windowIdOfTab(snapshot: ModelSnapshot, tabId: TabId): WindowId | null {
  for (const { windowId, state } of snapshot.windows) {
    if (state && findTab(state, tabId)) return windowId;
  }
  return null;
}

/**
 * タブのプロセスが終わり、次のキーで閉じるのを待っているか。表に出ているBoardのタブと
 * ポップアップを見る。終わった端末はサーバーが入力を捨てるので、このあいだのキーは
 * 端末へ書かずにモデルへ送って閉じさせる
 */
export function isTabExited(snapshot: ModelSnapshot, tabId: TabId): boolean {
  return snapshot.windows.some(({ state }) => {
    const workspace = state?.workspace;
    if (workspace?.popup?.tabId === tabId) return workspace.popup.exited;
    return workspace?.board?.exitedTabIds.includes(tabId) === true;
  });
}

/** ウィンドウの一覧（WindowManagerの`listWindows`と同じ形）。先頭がメインウィンドウ */
export function listWindowsOf(snapshot: ModelSnapshot): WindowListEntry[] {
  return snapshot.windows.map(({ windowId, state }, index) => ({
    windowId,
    persistent: index === 0,
    focused: windowId === snapshot.focusedWindowId,
    workspaceIds: state?.workspaceIds ?? [],
    activeWorkspaceId: state?.activeWorkspaceId ?? "",
    workspaceNames: Object.fromEntries(
      (state?.workspaces ?? []).flatMap((w) => (w.name === null ? [] : [[w.workspaceId, w.name]])),
    ),
  }));
}
