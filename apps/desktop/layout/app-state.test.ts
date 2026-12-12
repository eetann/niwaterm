import { expect, test } from "nsh/test";
import { createAppState } from "./app-state";
import { fakeSession } from "./fixtures/fake-session";

function leaves(app: ReturnType<typeof createAppState>): number {
  const count = (node: unknown): number => {
    const n = node as { kind: string; first?: unknown; second?: unknown };
    return n.kind === "leaf" ? 1 : count(n.first) + count(n.second);
  };
  const layout = app.manager.snapshot().workspace.board?.layout;
  return layout ? count(layout) : 0;
}

test("保存した状態から、分割とタブの並びを復元する", () => {
  const before = createAppState({ createSession: fakeSession, onAllWorkspacesClosed() {} });
  const tileId = before.manager.getFocusedTileId();
  if (!tileId) throw new Error("タイルがありません");
  before.manager.splitTile(tileId, "vertical");
  before.manager.newTab(tileId);
  const saved = before.manager.serializeForPersistence();
  before.dispose();

  const after = createAppState({
    createSession: fakeSession,
    onAllWorkspacesClosed() {},
    restoreFrom: saved,
  });
  expect(leaves(after)).toBe(2);
  const tabs = Object.keys(after.manager.snapshot().workspace.board?.tabs ?? {});
  expect(tabs.length).toBe(3);
  after.dispose();
});

test("保存した状態を復元しても、タブの数だけ端末セッションを作る", () => {
  let created = 0;
  const before = createAppState({ createSession: fakeSession, onAllWorkspacesClosed() {} });
  const saved = before.manager.serializeForPersistence();
  before.dispose();
  const after = createAppState({
    createSession: () => {
      created++;
      return fakeSession();
    },
    onAllWorkspacesClosed() {},
    restoreFrom: saved,
  });
  const tileId = after.manager.getFocusedTileId();
  const tabId = tileId ? after.manager.getActiveTabId(tileId) : null;
  if (!tabId) throw new Error("タブがありません");
  // PTYは大きさが分かってから起動する
  expect(created).toBe(0);
  after.manager.handleResize(tabId, 80, 24, 8, 16);
  expect(created).toBe(1);
  after.dispose();
});
