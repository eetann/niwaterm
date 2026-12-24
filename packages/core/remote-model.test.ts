import { describe, expect, test } from "./testing";
import {
  createModelReader,
  isTabExited,
  listWindowsOf,
  type ModelSnapshot,
  windowIdOfTab,
} from "./remote-model";
import type { TerminalSession, TerminalSessionOptions } from "./terminal-session";
import { listLeaves } from "./tile-layout";
import { createWindowManager } from "./window-manager";

function fakeSession(): TerminalSession {
  return {
    write: () => {},
    runCommandWhenReady: () => {},
    paste: () => {},
    mouseEvent: () => {},
    resize: () => false,
    setCellSize: () => {},
    setMaxScrollback: () => {},
    scroll: () => {},
    scrollToTop: () => {},
    scrollToBottom: () => {},
    jumpPrompt: () => false,
    renderState: () => ({
      kind: "terminal",
      html: "",
      cursorX: 0,
      cursorY: 0,
      cursorVisible: true,
      cursorShape: "block",
      viewportPinned: true,
      viewportOffset: 0,
      mouseTracking: false,
      mouseAnyMotion: false,
      mouseShape: "text",
      renderHeld: false,
      paletteCss: null,
      copyMode: null,
      kittyPlacements: [],
      kittyImages: [],
    }),
    dumpText: () => "",
    getRunningCommand: () => null,
    showNotice: () => {},
    isCopyMode: () => false,
    enterCopyMode: () => {},
    exitCopyMode: () => {},
    handleCopyModeKey: () => false,
    setCallbacks: () => {},
    dispose: () => {},
  };
}

/** タブ・Board・タイルの揃ったモデル */
function populated() {
  const manager = createWindowManager({
    initialCols: 80,
    initialRows: 24,
    platform: "linux",
    onDirty: () => {},
    onWindowOpened: () => {},
    onWindowClosed: () => {},
    onAllWindowsClosed: () => {},
    createSession: () => fakeSession(),
  });
  const workspaceId = manager.getActiveWorkspaceId();
  const firstTile = manager.getFocusedTileId() as string;
  const split = manager.splitTile(firstTile, "horizontal");
  if (!split) throw new Error("split failed");
  const browser = manager.newBrowserTab(split.tileId, "https://example.com");
  if (browser === null) throw new Error("newBrowserTab failed");
  const second = manager.newBoard(workspaceId);
  if (second === null) throw new Error("newBoard failed");
  const secondBoardId = second;
  const hiddenTab = manager.getActiveTabId(manager.getFocusedTileId() as string) as string;
  manager.setTabVar(hiddenTab, "branch", "main");
  manager.setTabName(hiddenTab, "hidden");
  manager.setBoardPhase(secondBoardId, "review");
  manager.setBoardWorktreePath(secondBoardId, "/repo/wt");
  manager.toggleZoomTile(manager.getFocusedTileId() as string);
  return { manager, browser, hiddenTab };
}

describe("createModelReader", () => {
  test("手元のWorkspaceManagerと同じ答えを状態だけから返す", () => {
    const { manager, browser, hiddenTab } = populated();
    const state = manager.snapshotOf(manager.mainWindowId);
    const reader = createModelReader(() => state);

    expect(reader.getFocusedTileId()).toBe(manager.getFocusedTileId());
    expect(reader.getActiveWorkspaceId()).toBe(manager.getActiveWorkspaceId());
    expect(reader.listWorkspaces()).toEqual(manager.listWorkspaces());

    const boards = manager.listWorkspaces().flatMap((w) => w.boards);
    const tabIds = boards.flatMap((b) => listLeaves(b.layout).flatMap((l) => l.tabIds));
    const tileIds = boards.flatMap((b) => listLeaves(b.layout).map((l) => l.id));
    expect(tabIds).toContain(hiddenTab);
    expect(tabIds).toContain(browser);
    for (const tabId of [...tabIds, "no-such-tab"]) {
      expect(reader.listTabVars(tabId)).toEqual(manager.listTabVars(tabId));
      expect(reader.getTabName(tabId)).toBe(manager.getTabName(tabId));
      expect(reader.getTabVar(tabId, "branch")).toEqual(manager.getTabVar(tabId, "branch"));
      expect(reader.locateTab(tabId)).toEqual(manager.locateTab(tabId));
      expect(reader.locateBrowserTab(tabId)).toEqual(manager.locateBrowserTab(tabId));
      expect(reader.isTabVisible(tabId)).toBe(manager.isTabVisible(tabId));
    }
    for (const tileId of tileIds) {
      expect(reader.getActiveTabId(tileId)).toBe(manager.getActiveTabId(tileId));
    }
    for (const { boardId } of boards) {
      expect(reader.getBoardPhase(boardId)).toBe(manager.getBoardPhase(boardId));
      expect(reader.getBoardWorktreePath(boardId)).toBe(manager.getBoardWorktreePath(boardId));
      expect(reader.getBoardFocusedCwd(boardId)).toBe(manager.getBoardFocusedCwd(boardId));
      expect(reader.getBoardFocusedShell(boardId)).toBe(manager.getBoardFocusedShell(boardId));
    }
  });

  test("状態が届く前は空のモデルとして答える", () => {
    const reader = createModelReader(() => null);
    expect(reader.getFocusedTileId()).toBeNull();
    expect(reader.listWorkspaces()).toEqual([]);
    expect(reader.locateTab("t")).toBeNull();
  });
});

describe("ウィンドウ", () => {
  test("タブを持つウィンドウと、ウィンドウの一覧をWindowManagerと同じ形で返す", () => {
    const { manager, hiddenTab } = populated();
    const snapshot: ModelSnapshot = {
      focusedWindowId: manager.getFocusedWindowId(),
      windows: manager
        .listWindows()
        .map(({ windowId }) => ({ windowId, state: manager.snapshotOf(windowId) })),
    };
    expect(windowIdOfTab(snapshot, hiddenTab)).toBe(manager.windowIdOfTab(hiddenTab));
    expect(windowIdOfTab(snapshot, "no-such-tab")).toBeNull();
    expect(listWindowsOf(snapshot)).toEqual(manager.listWindows());
  });
});

describe("isTabExited", () => {
  test("終わって閉じるのを待つポップアップとBoardのタブを見分ける", () => {
    const sessions: TerminalSessionOptions[] = [];
    const manager = createWindowManager({
      initialCols: 80,
      initialRows: 24,
      platform: "linux",
      onDirty: () => {},
      onWindowOpened: () => {},
      onWindowClosed: () => {},
      onAllWindowsClosed: () => {},
      createSession: (opts) => {
        sessions.push(opts);
        return fakeSession();
      },
    });
    const snapshotOf = (): ModelSnapshot => ({
      focusedWindowId: manager.getFocusedWindowId(),
      windows: manager
        .listWindows()
        .map(({ windowId }) => ({ windowId, state: manager.snapshotOf(windowId) })),
    });
    const boardTab = manager.getActiveTabId(manager.getFocusedTileId() as string) as string;
    manager.handleResize(boardTab, 80, 24, 8, 16);
    const popupTab = manager.openPopup({ command: "echo hi", holdOnExit: true });
    if (popupTab === null) throw new Error("openPopup failed");
    manager.handleResize(popupTab, 80, 24, 8, 16);
    const popupSession = sessions.find((s) => s.env?.["NIWATERM_TAB_ID"] === popupTab);
    if (!popupSession) throw new Error("popup session was not spawned");

    expect(isTabExited(snapshotOf(), popupTab)).toBe(false);
    popupSession.onExit?.(1);
    expect(isTabExited(snapshotOf(), popupTab)).toBe(true);
    expect(isTabExited(snapshotOf(), boardTab)).toBe(false);
    const boardSession = sessions.find((s) => s.env?.["NIWATERM_TAB_ID"] === boardTab);
    if (!boardSession) throw new Error("board session was not spawned");
    boardSession.onExit?.(1);
    expect(isTabExited(snapshotOf(), boardTab)).toBe(true);
    expect(isTabExited(snapshotOf(), "no-such-tab")).toBe(false);
  });
});
