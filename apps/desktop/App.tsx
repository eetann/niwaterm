import { cleanup, effect, mount, setTheme, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppInfo } from "niwaterm-native";
import { exit, platform } from "process";
import { resolveBoardNewTabCwd } from "../../src/core/board-worktree";
import { resolveBoard, resolveTerminal } from "../../src/core/config-resolve";
import { decideResumeCommand, isBoardResumeEnabled } from "../../src/core/resume-command";
import { bellEventOf } from "../../src/core/tab-context";
import { createAppConfig, type AppConfig } from "./config/app-config";
import { createAppIpcHandler } from "./ipc/app-ipc";
import { serveIpc } from "./ipc/ipc-server";
import { useKeybindings } from "./keys/use-keybindings";
import { createAppState, hostPlatform, type AppState } from "./layout/app-state";
import { BoardView } from "./layout/BoardView";
import { loadPersistedState, savePersistedState } from "./layout/persistence";
import { themeFromAppearance } from "./theme/app-theme";

const variant = AppInfo.variant();

/** UIの配色を設定の`appearance`へ追従させる */
function useAppTheme(config: AppConfig): void {
  effect(() => {
    try {
      setTheme(themeFromAppearance(config.resolved().appearance));
    } catch (err) {
      console.error(`[theme] 配色を反映できませんでした: ${String(err)}`);
    }
  });
}

/** CLI（niwa）からの接続を受ける。アプリを閉じるとソケットと`bridge-port`を消す */
function useIpcServer(app: AppState, config: AppConfig): void {
  const log = (message: string) => console.log(`[ipc] ${message}`);
  try {
    const serving = serveIpc({
      socketPath: AppInfo.socketPath(),
      bridge: platform === "windows",
      handler: createAppIpcHandler({
        appVariant: variant,
        pid: AppInfo.pid(),
        workspaceManager: app.manager,
        config,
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
  const persisted = loadPersistedState();
  if (persisted.kind === "unreadable") {
    console.error(`[layout] 前回の状態を読めないため、保存を止めます: ${persisted.reason}`);
  }
  // WorkspaceManagerと設定はお互いを引くので、設定は後から作ってここで受け取る
  let config: AppConfig | null = null;
  const resolved = () => config?.resolved() ?? null;
  const app = createAppState({
    restoreFrom: persisted.kind === "restored" ? persisted.state : null,
    persist: persisted.kind === "unreadable" ? undefined : (state) => savePersistedState(state),
    configured: {
      getDefaultShell: () => resolved()?.defaultShell,
      getDefaultCwd: () => resolved()?.workspaceDefaultCwd,
      getNewTabCwd: (worktreePath) => {
        const mode = resolved()?.board.newTabCwd;
        if (mode === undefined) return undefined;
        return resolveBoardNewTabCwd(mode, worktreePath, (p) => AppInfo.dirExists(p));
      },
      getBoardNaming: () => (resolved()?.board ?? resolveBoard(null)).naming,
      getMaxScrollback: () => (resolved()?.terminal ?? resolveTerminal(null)).scrollback,
      resolveResumeCommand: (command, override) => {
        const resume = resolved()?.resume;
        if (!resume || !isBoardResumeEnabled(override, resume.enabled)) return null;
        const decision = decideResumeCommand(command, resume.allow);
        return decision.ok ? decision.command : null;
      },
      onBell: (tabId) => {
        const current = resolved();
        if (!current) return;
        const event = bellEventOf(app.manager, tabId, true);
        if (!event) return;
        if (!current.bellHandler) {
          current.runDefaultBell(event);
          return;
        }
        Promise.resolve(current.bellHandler(event)).catch((err: unknown) => {
          console.error(`[config] bell handler failed: ${String(err)}`);
        });
      },
    },
    onAllWorkspacesClosed: () => {
      try {
        exit(0);
      } catch (err) {
        console.error(`[app] 終了できませんでした: ${String(err)}`);
      }
    },
  });
  cleanup(() => app.dispose());
  const appConfig = createAppConfig({
    manager: app.manager,
    platform: hostPlatform(),
    configDir: AppInfo.configDir(),
    packageEntry: AppInfo.configPackageEntry(),
    getShellRunEnv: () => ({
      NIWATERM_SOCKET: AppInfo.socketPath(),
      NIWATERM_APP_VARIANT: variant,
    }),
  });
  config = appConfig;
  cleanup(appConfig.watch());
  useAppTheme(appConfig);
  useIpcServer(app, appConfig);
  const keys = useKeybindings(app, appConfig);
  const appearance = appConfig.appearance;
  return (
    <View class="flex-1 bg-background">
      <BoardView
        app={app}
        fontSize={() => appearance().fontSize}
        lineHeight={() => appearance().lineHeight}
        holdInput={keys.awaiting}
        onHeldKey={keys.heldKey}
      />
    </View>
  );
}

mount(() => (
  <Window id="main" title={variant}>
    <App />
  </Window>
));
