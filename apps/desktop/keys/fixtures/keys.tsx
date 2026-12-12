// キーバインドのテスト用のアプリ。設定ファイルは読まず、既定のキーバインドを割り当てる
import { mount, signal, View } from "nsh";
import { Window } from "nsh/desktop";
import { createAppConfig } from "../../config/app-config";
import { hostPlatform } from "../../host-platform";
import { createAppState } from "../../layout/app-state";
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
  const renameRequest = signal<string | null>(null);
  const paletteOpen = signal(false);
  const keys = useKeybindings(
    app,
    config,
    () => {},
    (tabId) => renameRequest.set(tabId),
    {
      refresh: () => ({ ok: true }),
      toggle: () => ({ ok: true, visible: true }),
    },
    createSidebarState(config),
    () => paletteOpen.set(true),
  );
  return (
    <View class="flex-1">
      <BoardView
        app={app}
        fontSize={() => null}
        lineHeight={() => null}
        holdInput={keys.awaiting}
        onHeldKey={keys.heldKey}
        renameRequest={renameRequest}
        commandPalette={{
          open: paletteOpen,
          close: () => paletteOpen.set(false),
          runAction: (action) => keys.runAction(action),
        }}
      />
    </View>
  );
}

mount(() => (
  <Window id="main" title="keys">
    <App />
  </Window>
));
