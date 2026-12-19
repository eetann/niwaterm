// GUIがモデル（Window・Workspace・Board・Tile・Tab）へ触る口。手元のWindowManager（単体モード）と、
// サーバーのモデルを写したもの（クライアントモード、server/remote-manager.ts）の両方がこれを満たす。
//
// クライアントモードでは、変える操作はサーバーへ送るだけで答えを待たないので、戻り値を使わせない
// （`void`にする）。読むものは、サーバーから届いた状態から答えられるものだけを並べる。

import type { ModelReader } from "../../../packages/core/remote-model";
import type { WindowId, WindowListEntry } from "../../../packages/core/window-manager";
import type { AppRenderState, WorkspaceManager } from "../../../packages/core/workspace-manager";

/** 戻り値を捨てた形 */
type Discard<F> = F extends (...args: infer A) => unknown ? (...args: A) => void : never;

/** GUIが読むもの。サーバーから届いた状態から答えられる（packages/core/remote-model.ts） */
type ReadKeys = keyof ModelReader;

/** GUIが変える操作。クライアントモードではサーバーの`model.call`へ同じ名前で送る */
export const GUI_WRITE_METHODS = [
  "newWorkspace",
  "switchWorkspace",
  "closeWorkspace",
  "moveWorkspace",
  "moveWorkspaceBy",
  "setWorkspaceName",
  "newBoard",
  "switchBoard",
  "closeBoard",
  "moveBoard",
  "moveBoardBy",
  "moveBoardToWorkspace",
  "setBoardName",
  "setBoardPhase",
  "setBoardResume",
  "setBoardStartup",
  "setBoardWorktreePath",
  "splitTile",
  "newTab",
  "newBrowserTab",
  "setBrowserTabUrl",
  "openPopup",
  "closePopup",
  "togglePopupVisibility",
  "setPopupGeometry",
  "promotePopup",
  "switchTab",
  "cycleTab",
  "moveTab",
  "moveTabToSplit",
  "closeTab",
  "setTabName",
  "setTabAutoZoom",
  "setTabVar",
  "setTileName",
  "focusTile",
  "focusDirection",
  "toggleZoomTile",
  "resizeSplit",
  "resizeTileInDirection",
  "respawnTab",
  "clearBell",
  "clearBellOnVisibleTabs",
  "handleResize",
] as const;

type WriteKeys = (typeof GUI_WRITE_METHODS)[number];

/**
 * 変える操作のうち、答えをサーバーから届いた状態から出せるもの。`showTab`はタブがあるか
 */
type AnsweredKeys = "showTab";

/**
 * 手元の複製で行う端末の操作（入力・コピーモード・スクロール・マウス）。クライアントモードでは
 * サーバーへ送らず、タブの複製へ回す
 */
type TerminalKeys =
  | "handleInput"
  | "handlePaste"
  | "handleMouseEvent"
  | "enterCopyMode"
  | "handleCopyModeKey"
  | "handleScroll"
  | "handleScrollToTop"
  | "handleScrollToBottom"
  | "handleJumpPrompt";

/** 変える操作（戻り値は使わせない） */
export type GuiWriteMethods = { [K in WriteKeys]: Discard<WorkspaceManager[K]> };

/** 手元の複製で行う端末の操作と、状態から答えを出せる操作 */
export type GuiTerminalMethods = Pick<WorkspaceManager, TerminalKeys | AnsweredKeys>;

export type GuiWorkspaceManager = Pick<WorkspaceManager, ReadKeys> &
  GuiTerminalMethods &
  GuiWriteMethods;

export interface GuiWindowManager extends GuiWorkspaceManager {
  mainWindowId: WindowId;
  listWindows(): WindowListEntry[];
  hasWindow(windowId: WindowId): boolean;
  getFocusedWindowId(): WindowId;
  setFocusedWindow(windowId: WindowId): void;
  windowIdOfTab(tabId: string): WindowId | null;
  managerOf(windowId: WindowId): GuiWorkspaceManager;
  snapshotOf(windowId: WindowId): AppRenderState | null;
  newWindow(): void;
  closeWindow(windowId: WindowId): void;
  dispose(): void;
}
