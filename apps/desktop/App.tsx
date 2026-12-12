import { cleanup, computed, mount, signal, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppInfo } from "niwaterm-native";
import { exit, platform } from "process";
import { watchUserConfig } from "./config/user-config";
import { createAppIpcHandler } from "./ipc/app-ipc";
import { serveIpc } from "./ipc/ipc-server";
import { createAppState, type AppState } from "./layout/app-state";
import { BoardView } from "./layout/BoardView";

const variant = AppInfo.variant();

/** 設定ファイルのdefault export。読めるまで・設定ファイルが無ければnull */
const userConfig = signal<unknown>(null);

/** 設定ファイルを読み、変わるたびに読み直す。見張りはコンポーネントの中でしか始められない */
function useUserConfig(): void {
  const packageEntry = AppInfo.configPackageEntry();
  if (!packageEntry) {
    console.error("[config] @niwaterm/configが見つからないため、設定ファイルを読みません");
    return;
  }
  const stop = watchUserConfig({
    entry: `${AppInfo.configDir()}/niwaterm.config.ts`,
    packageEntry,
    // niwa APIはレイアウトなどを移植するまで空。設定から呼ぶと「niwa.xはありません」になる
    host: {
      niwa: {},
      log: (level, message) => console.log(`[config] ${level}: ${message}`),
    },
    onLoad: (config) => userConfig.set(config),
    onError: (message) => console.error(`[config] 設定ファイルを読めませんでした: ${message}`),
  });
  cleanup(stop);
}

/** 設定の`appearance.fontSize`。無い・数でなければnull（既定の大きさ） */
const fontSize = computed(() => {
  const config = userConfig();
  if (typeof config !== "object" || config === null) return null;
  const appearance = (config as { appearance?: unknown }).appearance;
  if (typeof appearance !== "object" || appearance === null) return null;
  const size = (appearance as { fontSize?: unknown }).fontSize;
  return typeof size === "number" && size > 0 ? size : null;
});

/** CLI（niwa）からの接続を受ける。アプリを閉じるとソケットと`bridge-port`を消す */
function useIpcServer(app: AppState): void {
  const log = (message: string) => console.log(`[ipc] ${message}`);
  try {
    const serving = serveIpc({
      socketPath: AppInfo.socketPath(),
      bridge: platform === "windows",
      handler: createAppIpcHandler({
        appVariant: variant,
        pid: AppInfo.pid(),
        workspaceManager: app.manager,
      }),
      log,
    });
    cleanup(() => serving.close());
  } catch (err) {
    // 同じアプリ名のインスタンスが既に動いているなど。CLIが使えないだけで、ターミナルは使える
    console.error(`[ipc] CLIからの接続を受けられません: ${String(err)}`);
  }
}

function App() {
  useUserConfig();
  const app = createAppState({
    onAllWorkspacesClosed: () => {
      try {
        exit(0);
      } catch (err) {
        console.error(`[app] 終了できませんでした: ${String(err)}`);
      }
    },
  });
  cleanup(() => app.dispose());
  useIpcServer(app);
  return (
    <View class="flex-1 bg-background">
      <BoardView app={app} fontSize={fontSize} />
    </View>
  );
}

mount(() => (
  <Window id="main" title={variant}>
    <App />
  </Window>
));
