// キーバインドのテスト用のアプリ。設定ファイルは読まず、既定のキーバインドを割り当てる
import { mount, signal, Text, View } from "nsh";
import type { PopupRenderState } from "../../../../packages/core/popup";
import { Window } from "nsh/desktop";
import { createAppConfig } from "../../config/app-config";
import { hostPlatform } from "../../host-platform";
import { createLocalAppState } from "../../layout/fixtures/local-app-state";
import type { UiRequest } from "../../layout/BoardDialogs";
import { BoardView } from "../../layout/BoardView";
import { fakeSession } from "../../layout/fixtures/fake-session";
import { useKeybindings } from "../use-keybindings";
import { createSidebarState } from "../../ui/sidebar-state";

/** ポップアップの位置と大きさ（割合を整数に丸める）。位置を決めていなければnone */
function popupGeometryLabel(popup: PopupRenderState | null): string {
  if (!popup || popup.x === undefined || popup.y === undefined) return "none";
  const r = (v: number | undefined) => Math.round(v ?? 0);
  return `${r(popup.x)},${r(popup.y)},${r(popup.width)},${r(popup.height)}`;
}

function App() {
  const app = createLocalAppState({ createSession: fakeSession });
  const config = createAppConfig({
    server: async () => null,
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
      openRemoteAccess: () => {},
      closeRemoteAccess: () => {},
      setServerAutostart: () => {},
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
      <Text>{`popup:${popupGeometryLabel(app.view().popup)}`}</Text>
      {/* ブラウザタブのページから転送されたキー（ctrl+b・d・もう一度ctrl+b）の代わり */}
      <View
        testID="page-prefix"
        class="h-2 w-2"
        onPress={() =>
          keys.feedKey({
            key: "b",
            code: "KeyB",
            ctrlKey: true,
            metaKey: false,
            altKey: false,
            shiftKey: false,
          })
        }
      />
      <View
        testID="page-d"
        class="h-2 w-2"
        onPress={() =>
          keys.feedKey({
            key: "d",
            code: "KeyD",
            ctrlKey: false,
            metaKey: false,
            altKey: false,
            shiftKey: false,
          })
        }
      />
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
