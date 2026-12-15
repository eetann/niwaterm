import { expect, test } from "nsh/test";
import { createAppState } from "./app-state";
import { fakeSession } from "./fixtures/fake-session";
import { tabAgentDot } from "./TabBar";

/** 一覧はmicrotaskでまとめて組み直されるので、それを待つ */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test("エージェントが作業中・確認待ちのタブだけ点を出し、待機中やエージェントの無いタブには出さない", async () => {
  const app = createAppState({ createSession: fakeSession, onAllWorkspacesClosed() {} });
  const tileId = app.manager.getFocusedTileId();
  if (!tileId) throw new Error("タイルがありません");
  const tabId = app.manager.getActiveTabId(tileId);
  if (!tabId) throw new Error("タブがありません");
  expect(tabAgentDot(app.view(), tabId)).toBe(null);

  app.manager.setTabVar(tabId, "agent", "claude");
  app.manager.setTabVar(tabId, "agent_status", "working");
  await settle();
  expect(tabAgentDot(app.view(), tabId)).toBe("working");

  app.manager.setTabVar(tabId, "agent_status", "blocked");
  await settle();
  expect(tabAgentDot(app.view(), tabId)).toBe("blocked");

  app.manager.setTabVar(tabId, "agent_status", "idle");
  await settle();
  expect(tabAgentDot(app.view(), tabId)).toBe(null);
  app.dispose();
});
