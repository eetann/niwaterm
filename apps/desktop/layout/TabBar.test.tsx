import { expect, test } from "nsh/test";
import { createLocalAppState } from "./fixtures/local-app-state";
import { fakeSession } from "./fixtures/fake-session";
import { tabAgentDot } from "./TabBar";

/** 一覧は変えたときに予約したmicrotaskで組み直されるので、その後に積んだmicrotaskまで待つ */
const settle = () => Promise.resolve();

test("エージェントが作業中・確認待ちのタブだけ点を出し、待機中やエージェントの無いタブには出さない", async () => {
  const app = createLocalAppState({ createSession: fakeSession });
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
