// サイドバーのテスト用のアプリ。PTYを起動せず、Boardを2つにしてサイドバーを出す
import { mount, View } from "nsh";
import { Window } from "nsh/desktop";
import { createAppConfig } from "../../config/app-config";
import { hostPlatform } from "../../host-platform";
import { createAppState } from "../app-state";
import { BoardView } from "../BoardView";
import { fakeSession } from "./fake-session";

function App() {
  const app = createAppState({ createSession: fakeSession, onAllWorkspacesClosed() {} });
  const config = createAppConfig({
    manager: app.manager,
    platform: hostPlatform(),
    configDir: "",
    packageEntry: null,
    getShellRunEnv: () => ({}),
  });
  app.manager.newBoard(app.manager.getActiveWorkspaceId());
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
      />
    </View>
  );
}

mount(() => (
  <Window id="main" title="sidebar">
    <App />
  </Window>
));
