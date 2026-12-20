// サイドバーのテスト用のアプリ。PTYを起動せず、Boardを2つにしてサイドバー（既定のツールバー付き）を出す
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { createAppConfig } from "../../config/app-config";
import { hostPlatform } from "../../host-platform";
import { createLocalAppState } from "./local-app-state";
import { BoardView } from "../BoardView";
import { useSidebarToolbar } from "../../ui/sidebar-toolbar";
import { fakeSession } from "./fake-session";
import { applyAndBindStartupLayout } from "../../../../packages/core/board-startup";
import { createLayoutSource } from "../../config/project-config";

function App() {
  // ポップアップなどで走らせたコマンド（cwdと一緒に）
  const lastCommand = signal("none");
  const app = createLocalAppState({
    createSession: (opts) => {
      if (opts.command !== undefined) lastCommand.set(`${opts.cwd ?? ""}$ ${opts.command}`);
      return fakeSession();
    },
  });
  const baseConfig = createAppConfig({
    server: async () => null,
    platform: hostPlatform(),
    configDir: "",
    packageEntry: null,
    getShellRunEnv: () => ({}),
  });
  // 起動時レイアウトのメニューに、開けない誤りのあるプリセットを並べる
  const config = {
    ...baseConfig,
    resolved: () => ({
      ...baseConfig.resolved(),
      layouts: {
        broken: {
          layout: {
            kind: "split",
            orientation: "vertical",
            first: { kind: "tile", tabs: [{ focus: true }] },
            second: { kind: "tile", tabs: [{ focus: true }] },
          },
        },
      },
    }),
  } satisfies typeof baseConfig;
  app.manager.newBoard(app.manager.getActiveWorkspaceId());
  const toolbar = useSidebarToolbar(app, config, () => "");
  // ツールバーのボタンが頼んだアクション
  const lastAction = signal("none");
  const width = signal(208);
  const collapsed = signal<ReadonlySet<string>>(new Set());
  const firstBoard = () => app.view().workspaces[0]?.boards[0];
  return (
    <View class="flex-1">
      <Text>{`action:${lastAction()}`}</Text>
      <Text>{`width:${width()}`}</Text>
      <Text>{`order:${app
        .view()
        .workspaces.map((w) => w.boards.map((b) => b.boardId).join(","))
        .join("|")}`}</Text>
      <Text>{`command:${lastCommand()}`}</Text>
      <Text>{`startup:${firstBoard()?.startup?.preset ?? "none"}`}</Text>
      <Text>{`resume:${String(firstBoard()?.resume ?? "default")}`}</Text>
      <BoardView
        app={app}
        config={config}
        // サーバーの代わりに手元のモデルへ適用する
        applyStartupLayout={(input) =>
          applyAndBindStartupLayout(
            app.manager,
            [],
            createLayoutSource(config.resolved().layouts),
            input,
          )
        }
        fontSize={() => null}
        lineHeight={() => null}
        holdInput={() => false}
        onHeldKey={() => {}}
        sidebarVisible={() => true}
        sidebarWidth={width}
        onResizeSidebar={(w) => width.set(Math.round(w))}
        sidebarCollapsed={collapsed}
        onToggleSidebarCollapsed={(id) => {
          const next = new Set(collapsed());
          if (next.has(id)) next.delete(id);
          else next.add(id);
          collapsed.set(next);
        }}
        sidebarToolbar={{
          state: toolbar,
          onAction: (action) => lastAction.set(action),
          windowDrag: () => false,
          controlsInset: () => 0,
        }}
      />
    </View>
  );
}

mount(() => (
  <Window id="main" title="sidebar">
    <App />
  </Window>
));
