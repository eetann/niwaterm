import { describe, expect, test } from "./testing";
import {
  bellEventOf,
  commandTemplateContextOf,
  hoverButtonContextOf,
  linkEventOf,
  statusBarContextOf,
} from "./tab-context";
import type { TileLeaf } from "./tile-layout";
import { createWorkspaceManager } from "./workspace-manager";

function setup() {
  const mgr = createWorkspaceManager({
    initialCols: 80,
    initialRows: 24,
    onDirty: () => {},
    onAllWorkspacesClosed: () => {},
    createSession: () => {
      throw new Error("端末セッションは使わない");
    },
  });
  const leaf = mgr.snapshot().workspace.board!.layout as TileLeaf;
  return { mgr, tileId: leaf.id, tabId: leaf.activeTabId };
}

describe("statusBarContextOf", () => {
  test("名前の無いワークスペース・Boardは連番で呼ぶ", () => {
    const { mgr, tabId } = setup();
    const ctx = statusBarContextOf("window-0", mgr.snapshot());
    expect(ctx).toMatchObject({
      windowId: "window-0",
      workspaceName: "Workspace 1",
      tabId,
      vars: {},
    });
    expect(ctx.cwd).toBeUndefined();
  });

  test("フォーカス中タイルのアクティブタブを基準にする", () => {
    const { mgr, tileId, tabId } = setup();
    mgr.setTabVar(tabId, "cwd", "/first");
    const split = mgr.splitTile(tileId, "vertical");
    mgr.setTabVar(split!.tabId, "cwd", "/second");
    mgr.setTabName(split!.tabId, "右");
    mgr.focusTile(split!.tileId);
    expect(statusBarContextOf("window-0", mgr.snapshot())).toMatchObject({
      tabId: split!.tabId,
      cwd: "/second",
      tabName: "右",
    });
    mgr.focusTile(tileId);
    expect(statusBarContextOf("window-0", mgr.snapshot()).cwd).toBe("/first");
  });

  test("明示した名前を自動名より優先する", () => {
    const { mgr } = setup();
    const boardId = mgr.snapshot().workspace.activeBoardId as string;
    mgr.setBoardName(boardId, "レビュー");
    mgr.setWorkspaceName(mgr.getActiveWorkspaceId(), "仕事");
    expect(statusBarContextOf("window-0", mgr.snapshot())).toMatchObject({
      workspaceName: "仕事",
      boardName: "レビュー",
    });
  });

  test("Boardが無いワークスペースではタブ・Boardを空にする", () => {
    const { mgr } = setup();
    const id = mgr.newWorkspace();
    mgr.closeBoard(mgr.snapshot().workspace.activeBoardId as string);
    const snap = mgr.snapshot();
    expect(snap.activeWorkspaceId).toBe(id);
    expect(statusBarContextOf("window-0", snap)).toMatchObject({
      workspaceName: "Workspace 2",
      boardId: null,
      boardName: null,
      tabId: null,
      vars: {},
    });
  });
});

describe("hoverButtonContextOf / commandTemplateContextOf", () => {
  test("cwdはタブ変数から引く", () => {
    const { mgr, tabId } = setup();
    mgr.setTabVar(tabId, "cwd", "/work");
    mgr.setTabName(tabId, "editor");
    const vars = { cwd: "/work" };
    expect(hoverButtonContextOf(mgr, tabId)).toEqual({
      tabId,
      cwd: "/work",
      vars,
      tabName: "editor",
    });
    expect(commandTemplateContextOf(mgr, tabId)).toEqual({ tabId, cwd: "/work", vars });
  });

  test("タブが無いときは空", () => {
    const { mgr } = setup();
    expect(commandTemplateContextOf(mgr, null).vars).toEqual({});
    expect(hoverButtonContextOf(mgr, "no-such-tab").vars).toEqual({});
  });
});

describe("bellEventOf", () => {
  test("表示中のタブ・エージェントの状態を載せる", () => {
    const { mgr, tileId, tabId } = setup();
    mgr.setTabVar(tabId, "agent_status", "working");
    expect(bellEventOf(mgr, tabId, true)).toMatchObject({
      tabId,
      tileId,
      windowFocused: true,
      visible: true,
      agentStatus: "working",
    });
  });

  test("背面のタブはvisible:false", () => {
    const { mgr, tileId, tabId } = setup();
    const front = mgr.newTab(tileId) as string;
    mgr.switchTab(tileId, front);
    const event = bellEventOf(mgr, tabId, true);
    expect(event?.visible).toBe(false);
    expect(event?.agentStatus).toBeNull();
  });

  test("閉じた直後のタブならnull", () => {
    expect(bellEventOf(setup().mgr, "no-such-tab", true)).toBeNull();
  });
});

describe("linkEventOf", () => {
  test("タブのタイルとcwdを載せる", () => {
    const { mgr, tileId, tabId } = setup();
    mgr.setTabVar(tabId, "cwd", "/work");
    expect(linkEventOf(mgr, tabId, "https://example.com", "例")).toEqual({
      url: "https://example.com",
      text: "例",
      tabId,
      tileId,
      cwd: "/work",
    });
  });

  test("ポップアップのタブは、フォーカス中のタイルで代える", () => {
    const { mgr, tileId } = setup();
    const popupTabId = mgr.openPopup() as string;
    expect(linkEventOf(mgr, popupTabId, "https://example.com", "例").tileId).toBe(tileId);
  });
});
