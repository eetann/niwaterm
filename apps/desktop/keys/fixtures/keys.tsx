// キーバインドのテスト用のアプリ。設定ファイルは読まず、既定のキーバインドを割り当てる
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { createAppConfig } from "../../config/app-config";
import { hostPlatform } from "../../host-platform";
import { createAppState } from "../../layout/app-state";
import type { UiRequest } from "../../layout/BoardDialogs";
import { BoardView } from "../../layout/BoardView";
import { fakeSession } from "../../layout/fixtures/fake-session";
import { useKeybindings } from "../use-keybindings";
import { createSidebarState } from "../../ui/sidebar-state";

function App() {
  const app = createAppState({ createSession: fakeSession, onAllWorkspacesClosed() {} });
  const config = createAppConfig({
    manager: app.manager,
    platform: hostPlatform(),
    configDir: "",
    packageEntry: null,
    getShellRunEnv: () => ({}),
  });
  const uiRequest = signal<UiRequest | null>(null);
  const keys = useKeybindings(
    app,
    config,
    {
      quit: () => {},
      openUi: (request) => uiRequest.set(request),
      newWindow: () => {},
      closeWindow: () => {},
    },
    {
      refresh: () => ({ ok: true }),
      toggle: () => ({ ok: true, visible: true }),
    },
    createSidebarState(config),
  );
  return (
    <View class="flex-1">
      <Text>{`boards:${app
        .view()
        .workspaces.map((w) => w.boards.length)
        .join("+")}`}</Text>
      <Text>
        {`board:${app
          .view()
          .workspaces.flatMap((w) => w.boards.map((b) => b.name ?? ""))
          .join(",")}`}
      </Text>
      <Text>{`focused:${app.view().focusedTileId ?? ""}`}</Text>
      <BoardView
        app={app}
        fontSize={() => null}
        lineHeight={() => null}
        holdInput={keys.awaiting}
        onHeldKey={keys.heldKey}
        config={config}
        runAction={(action) => keys.runAction(action)}
        uiRequest={uiRequest}
        onUiRequestTaken={() => uiRequest.set(null)}
      />
    </View>
  );
}

mount(() => (
  <Window id="main" title="keys">
    <App />
  </Window>
));
