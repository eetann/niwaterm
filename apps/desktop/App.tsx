import { cleanup, computed, effect, mount, setTheme, signal, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppInfo } from "niwaterm-native";
import { exit, platform } from "process";
import { isNiwatermConfig, resolveAppearance } from "../../src/core/config-resolve";
import { watchUserConfig } from "./config/user-config";
import { createAppIpcHandler } from "./ipc/app-ipc";
import { serveIpc } from "./ipc/ipc-server";
import { createAppState, type AppState } from "./layout/app-state";
import { BoardView } from "./layout/BoardView";
import { loadPersistedState, savePersistedState } from "./layout/persistence";
import { themeFromAppearance } from "./theme/app-theme";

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

/** 設定の`appearance`を既定値で埋めたもの。設定が無い・読めなければ既定値 */
const appearance = computed(() => {
  const config = userConfig();
  return resolveAppearance(isNiwatermConfig(config) ? config : null, {
    // 背景画像はまだ描かないので、パスの解決もしない
    resolveBackgroundImage: (value) => value,
  });
});

/** 設定の`appearance.fontSize` */
const fontSize = computed(() => appearance().fontSize);

/** UIの配色を`appearance`へ追従させる */
function useAppTheme(): void {
  effect(() => {
    try {
      setTheme(themeFromAppearance(appearance()));
    } catch (err) {
      console.error(`[theme] 配色を反映できませんでした: ${String(err)}`);
    }
  });
}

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
  useAppTheme();
  const persisted = loadPersistedState();
  if (persisted.kind === "unreadable") {
    console.error(`[layout] 前回の状態を読めないため、保存を止めます: ${persisted.reason}`);
  }
  const app = createAppState({
    restoreFrom: persisted.kind === "restored" ? persisted.state : null,
    persist: persisted.kind === "unreadable" ? undefined : (state) => savePersistedState(state),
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
      <BoardView app={app} fontSize={fontSize} lineHeight={() => appearance().lineHeight} />
    </View>
  );
}

mount(() => (
  <Window id="main" title={variant}>
    <App />
  </Window>
));
