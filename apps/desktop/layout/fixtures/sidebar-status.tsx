// サイドバーの状態表示のテスト用のアプリ。PTYを起動せず、ワークスペースを2つにして、
// 先頭のBoardをズーム中・起動時レイアウトに紐づけ、エージェントが作業中の状態で出す。見出しの▼で折りたためる
import { mount, signal, View } from "nsh";
import { Window } from "nsh/desktop";
import { createAppConfig } from "../../config/app-config";
import { hostPlatform } from "../../host-platform";
import { createAppState } from "../app-state";
import { BoardView } from "../BoardView";
import { fakeSession } from "./fake-session";

function App() {
  const app = createAppState({
    createSession: () => fakeSession(),
    onAllWorkspacesClosed() {},
  });
  const config = createAppConfig({
    manager: app.manager,
    platform: hostPlatform(),
    configDir: "",
    packageEntry: null,
    getShellRunEnv: () => ({}),
  });
  const firstWorkspace = app.manager.getActiveWorkspaceId();
  const firstBoard = app.view().workspaces[0]?.boards[0]?.boardId;
  const focusedTile = app.manager.getFocusedTileId();
  if (firstBoard) {
    app.manager.setBoardStartup(firstBoard, { preset: "dev", restoreMode: "layout" });
  }
  if (focusedTile) app.manager.toggleZoomTile(focusedTile);
  const focusedTab = focusedTile ? app.manager.getActiveTabId(focusedTile) : null;
  if (focusedTab) {
    app.manager.setTabVar(focusedTab, "agent", "claude");
    app.manager.setTabVar(focusedTab, "agent_status", "working");
    app.manager.setTabVar(focusedTab, "agent_status_text", "Running tests");
  }
  app.refresh();
  app.manager.newWorkspace();
  app.manager.switchWorkspace(firstWorkspace);
  const collapsed = signal<ReadonlySet<string>>(new Set());
  return (
    <View class="flex-1">
      <BoardView
        app={app}
        config={config}
        fontSize={() => null}
        lineHeight={() => null}
        holdInput={() => false}
        onHeldKey={() => {}}
        sidebarVisible={() => true}
        sidebarCollapsed={collapsed}
        onToggleSidebarCollapsed={(id) => {
          const next = new Set(collapsed());
          if (next.has(id)) next.delete(id);
          else next.add(id);
          collapsed.set(next);
        }}
      />
    </View>
  );
}

mount(() => (
  <Window id="main" title="sidebar-status">
    <App />
  </Window>
));
