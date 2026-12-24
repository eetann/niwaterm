// サイドバーのホストのタブのテスト用のアプリ。自分のPCと接続先1台のタブを出し、押された操作を文字で見せる
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { createAppConfig } from "../../config/app-config";
import { hostPlatform } from "../../host-platform";
import { createLocalAppState } from "./local-app-state";
import { BoardView } from "../BoardView";
import { fakeSession } from "./fake-session";
import type { SidebarHosts, SidebarHostTab } from "../SidebarHosts";

function App() {
  const app = createLocalAppState({ createSession: () => fakeSession() });
  const config = createAppConfig({
    server: async () => null,
    platform: hostPlatform(),
    configDir: "",
    packageEntry: null,
    getShellRunEnv: () => ({}),
  });
  const lastEvent = signal("none");
  const displayedId = signal("local");
  const tabs = signal<SidebarHostTab[]>([
    { id: "local", name: "このPC", status: "connected", local: true },
    { id: "host-1", name: "my-desktop", status: "waiting", local: false },
  ]);
  const hosts: SidebarHosts = {
    tabs,
    displayedId,
    saved: () => [{ id: "host-2", name: "office", address: "office:47321" }],
    onSelect: (id) => displayedId.set(id),
    onConnectNew: () => lastEvent.set("connect-new"),
    onConnectSaved: (id) => lastEvent.set(`connect-saved:${id}`),
    onRetry: (id) => lastEvent.set(`retry:${id}`),
    onRename: (id, current) => lastEvent.set(`rename:${id}:${current}`),
    onDisconnect: (id) => lastEvent.set(`disconnect:${id}`),
    onRemove: (id, name) => lastEvent.set(`remove:${id}:${name}`),
  };
  return (
    <View class="flex-1">
      <Text>{`event:${lastEvent()}`}</Text>
      <Text>{`displayed:${displayedId()}`}</Text>
      <Text>{`workspaces:${app.view().workspaces.length}`}</Text>
      <BoardView
        app={app}
        config={config}
        applyStartupLayout={async () => ({ ok: false, error: "unused" })}
        fontSize={() => null}
        lineHeight={() => null}
        holdInput={() => false}
        onHeldKey={() => {}}
        sidebarVisible={() => true}
        sidebarHosts={hosts}
      />
    </View>
  );
}

mount(() => (
  <Window id="main" title="sidebar-hosts">
    <App />
  </Window>
));
