import type { NiwaNotifyOptions, StatusBarContext } from "@niwaterm/config";
import { cleanup, effect, Image, mount, openUrl, setTheme, signal, untracked, View } from "nsh";
import { Application, displays, Window, type WindowRef } from "nsh/desktop";
import { AppInfo } from "niwaterm-native";
import { platform } from "process";
import { resolveBoardNewTabCwd } from "../../packages/core/board-worktree";
import {
  APPLY_STARTUP_LAYOUT,
  type ApplyAndBindStartupLayoutResult,
  applyStartupLayouts,
} from "../../packages/core/board-startup";
import { resolveBoard, resolveTerminal } from "../../packages/core/config-resolve";
import { decideResumeCommand, isBoardResumeEnabled } from "../../packages/core/resume-command";
import { defaultWindowFrame } from "../../packages/core/window-frame";
import { bellEventOf } from "../../packages/core/tab-context";
import { createTextRememberedValuesStore } from "../../packages/core/command-templates";
import { createDirExistenceCache } from "../../packages/core/dir-existence";
import { createWslHomeResolver } from "../../packages/core/wsl-home";
import { lookupWslHome } from "./terminal/wsl-home-lookup";
import type { TabId } from "../../packages/core/tile-layout";
import { createAppConfig, hostClipboard, type AppConfig } from "./config/app-config";
import { createLayoutSource } from "./config/project-config";
import { createAppIpcHandler, createGuiFeatures } from "./ipc/app-ipc";
import { createNotifier } from "./ui/notifier";
import { setCopiedWindowSource } from "./terminal/clipboard";
import { serveIpc } from "./ipc/ipc-server";
import {
  connectRemoteModel,
  createRemoteAppState,
  type RemoteModelConnection,
} from "./server/remote-app-state";
import { cancelUiRequest, type UiRequest } from "./layout/BoardDialogs";
import type { NiwaUiHost } from "../../packages/core/niwa-ui";
import { createToaster } from "./ui/toaster";
import { createUiDialogs } from "./ui/ui-dialog";
import { setLayoutKeystroke } from "./keys/keystroke";
import { useKeybindings } from "./keys/use-keybindings";
import { hostPlatform } from "./host-platform";
import { createAppState, type AppState, type AppStates } from "./layout/app-state";
import { BoardView } from "./layout/BoardView";
import { popupCaptureFiles } from "./terminal/popup-capture-files";
import { detectShellProfiles } from "./terminal/shell-profiles";
import { setTerminalColors } from "./terminal/session";
import {
  createStateSaver,
  loadPersistedState,
  PERSISTED_BACKUP_FILE,
  PERSISTED_FILE,
} from "./layout/persistence";
import { themeFromAppearance } from "./theme/app-theme";
import { backgroundLayerOf } from "./theme/background";
import { themeRevision } from "./ui/icons";
import { StatusBar, useStatusBar } from "./ui/status-bar";
import { createSidebarState } from "./ui/sidebar-state";
import { SIDEBAR_TOOLBAR_HEIGHT, useSidebarToolbar } from "./ui/sidebar-toolbar";
import { WindowResizeEdges } from "./ui/window-resize-edges";
import { type GuiFeatures, guiFeatureHandlers } from "../../packages/core/gui-features";
import { guiNiwaHandlers } from "../../packages/core/gui-niwa";
import type { Handler } from "../../packages/protocol/src/rpc";
import { createIpcRelay } from "./server/ipc-relay";
import { decideGuiClose, GUI_CLOSE_DIALOG } from "./server/gui-close";
import { connectOrLaunchServer } from "./server/server-launch";
import { SERVER_SHUTDOWN } from "../../packages/protocol/src/lifecycle";

const variant = AppInfo.variant();

/** フォーカスのあるOSウィンドウ。メインウィンドウは開いた直後に前面へ出るので、入れた状態から始める */
const focusedWindows = new Set<string>(["main"]);

/** 開いているOSウィンドウ。キーはWindowManagerのウィンドウid */
const windowRefs = new Map<string, WindowRef>();

/** コマンドテンプレートの前回入力値の保存先（状態ディレクトリ） */
const REMEMBERED_VALUES_FILE = "command-template-values.json";

/** UIと端末の配色を設定の`appearance`へ追従させる */
function useAppTheme(config: AppConfig): void {
  effect(() => {
    const { foreground, background, cursor, ansiColors, ui } = config.resolved().appearance;
    setTerminalColors({
      foreground,
      background,
      cursor,
      ansiColors,
      selection: ui.accent,
      searchHit: ui.warning,
    });
  });
  effect(() => {
    try {
      const theme = themeFromAppearance(config.resolved().appearance);
      // setThemeはnshのテーマのsignalへ書く。設定を外の状態へ渡す一手なので追跡から外す
      untracked(() => setTheme(theme));
      // 自分が増やした値を読んで、この効果を回し直さないため
      untracked(() => themeRevision.update((n) => n + 1));
    } catch (err) {
      console.error(`[theme] 配色を反映できませんでした: ${String(err)}`);
    }
  });
}

/**
 * 一時ウィンドウを開く大きさ。主ディスプレイの作業領域に対する割合で決める。
 * 指定しないとnshの既定の大きさ（macOSでは480x360）で開き、ターミナルとしては狭すぎる
 */
function newWindowSize(): { width: number; height: number } {
  const workAreas = [...untracked(displays)]
    .sort((a, b) => Number(b.primary) - Number(a.primary))
    .map(({ visibleBounds: { origin, size } }) => ({
      x: origin.x,
      y: origin.y,
      width: size.width,
      height: size.height,
    }));
  const { width, height } = defaultWindowFrame(workAreas);
  return { width, height };
}

/**
 * CLI（niwa）からの接続を受ける。アプリを閉じるとソケットと`bridge-port`を消す。
 * サーバーへ繋いでいるときは、受けた要求をサーバーへ中継する（CLIはGUIのソケットへ繋いでくるため）
 */
function useIpcServer(
  app: AppStates,
  remote: RemoteModelConnection | null,
  config: AppConfig,
  features: GuiFeatures,
): void {
  const log = (message: string) => console.log(`[ipc] ${message}`);
  const handler =
    app.local !== null
      ? createAppIpcHandler({
          appVariant: variant,
          pid: AppInfo.pid(),
          windowManager: app.local,
          config,
          features,
        })
      : remote !== null
        ? createIpcRelay((method, params) => remote.client.call(method, params))
        : null;
  if (handler === null) return;
  try {
    const serving = serveIpc({
      socketPath: AppInfo.socketPath(),
      bridge: platform === "windows",
      handler,
      log,
    });
    cleanup(() => serving.close());
  } catch (err) {
    // 同じアプリ名のインスタンスが既に動いているなど。CLIが使えないだけで、ターミナルは使える
    console.error(`[ipc] CLIからの接続を受けられません: ${String(err)}`);
  }
}

/** サーバーから回ってくるGUIの機能の呼び出しに答え始める */
function serveGui(remote: RemoteModelConnection, handlers: Record<string, Handler>): void {
  remote.serveGui(handlers).catch((err: unknown) => {
    // 名乗れなくても描画と入力は使える。CLIのフォント・通知などGUIの機能だけが使えない
    console.error(`[server] GUIとして名乗れませんでした: ${String(err)}`);
  });
}

/**
 * 起動時レイアウト（restoreMode: "layout"）のBoardをプリセットで組み直す。返り値は済んだか。
 * 済むまでBoardを描かない。描くとタブの大きさが分かってPTYが起動し、プリセットのcommandを取りこぼすため
 */
function useStartupLayouts(
  app: AppState,
  config: AppConfig,
  notify: (options: NiwaNotifyOptions) => void,
): () => boolean {
  // サーバーへ繋いでいるときは、起動時レイアウトを適用しない（サーバーのモデルへはまだ組めない）
  if (app.local === null) return () => true;
  const ready = signal(false);
  const resolved = config.resolved();
  applyStartupLayouts(
    app.local,
    resolved.shellProfiles,
    createLayoutSource(resolved.layouts),
    resolved.resume.allow,
    (error) => {
      console.error(`[layout] ${error.title}: ${error.body}`);
      notify(error);
    },
  )
    .catch((err: unknown) => {
      console.error(`[layout] 起動時レイアウトを適用できませんでした: ${String(err)}`);
      notify({ title: "起動時レイアウトを適用できませんでした", body: String(err) });
    })
    .finally(() => ready.set(true));
  return ready;
}

/** 設定ファイルをエディタで書くための型定義を設定ディレクトリへ置く。設定の読み込みには関係しない */
function syncConfigTypes(): void {
  AppInfo.syncConfigTypes().then(
    (result) => {
      if (result === "synced") console.log("[config] 設定ファイル向けの型定義を同期しました");
      if (result === "missing")
        console.log("[config] 設定ファイル向けの型定義が同梱されていません");
    },
    (err: unknown) =>
      console.error(`[config] 設定ファイル向けの型定義を同期できませんでした: ${String(err)}`),
  );
}

// 設定の記号のキー（`:`など）を、US配列ではなく実際のキーボード配列のキーへ割り当てる
setLayoutKeystroke((symbol) => AppInfo.keystrokeForChar(symbol));

/** `remote`はサーバーへの接続。あればモデルはサーバーのものを描き、状態の保存・復元はサーバーが行う（ADR 0011） */
function App(props: { remote: RemoteModelConnection | null }) {
  const persisted: ReturnType<typeof loadPersistedState> =
    props.remote === null ? loadPersistedState() : { kind: "none" };
  // WorkspaceManagerと設定はお互いを引くので、設定は後から作ってここで受け取る
  let config: AppConfig | null = null;
  const resolved = () => config?.resolved() ?? null;
  // 描き直すたびに問い合わせるので、statは裏で間隔を空けて回す（dir-existence.ts）
  const worktreeExistence = createDirExistenceCache({
    onChange: () => app.refresh(),
    dirExists: async (path) => AppInfo.dirExists(path),
  });
  cleanup(() => worktreeExistence.dispose());
  const isFocused = (windowId: string) =>
    focusedWindows.has(windowId === app.manager.mainWindowId ? "main" : windowId);
  const app: AppStates =
    props.remote !== null
      ? createRemoteAppState({
          connection: props.remote,
          getMaxScrollback: () => (resolved()?.terminal ?? resolveTerminal(null)).scrollback,
          isWindowFocused: isFocused,
          onDisconnected: (error) => {
            // モデルも端末もサーバーにあるので、繋がっていないGUIでは何もできない
            const exiting = props.remote?.exiting() ?? null;
            if (exiting !== null) {
              console.log(`[server] サーバーが止まったので終わります（${exiting.reason}）`);
              Application.quit();
              return;
            }
            console.error(`[server] ${error}`);
            Application.quit();
          },
          log: (message) => console.log(`[server] ${message}`),
        })
      : createAppState({
          restoreFrom: persisted.kind === "restored" ? persisted.state : null,
          persist: persisted.kind === "unreadable" ? undefined : createStateSaver(),
          isWindowFocused: isFocused,
          popupCaptureFiles,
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
            isWorktreeMissing: (worktreePath) => worktreeExistence.isMissing(worktreePath),
            onBell: (tabId) => {
              const current = resolved();
              if (!current) return;
              const windowId = app.manager.windowIdOfTab(tabId);
              const event = bellEventOf(
                app.manager,
                tabId,
                windowId !== null && isFocused(windowId),
              );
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
              Application.quit();
            } catch (err) {
              console.error(`[app] 終了できませんでした: ${String(err)}`);
            }
          },
        });
  cleanup(() => app.dispose());
  setCopiedWindowSource(() => app.manager.getFocusedWindowId());
  // キーバインド・設定に頼まれたダイアログと、それを開くウィンドウ（頼まれた時点でフォーカスしていたもの）
  const uiRequest = signal<{ windowId: string; request: UiRequest } | null>(null);
  const openUi = (request: UiRequest) => {
    const pending = untracked(uiRequest);
    if (pending) cancelUiRequest(pending.request);
    uiRequest.set({ windowId: app.manager.getFocusedWindowId(), request });
  };
  const toaster = createToaster();
  // 閉じたら端末へ入力を戻す（refocusTerminalは後で作るので、呼ぶときに引く）
  const uiDialogs = createUiDialogs({ refocus: () => refocusTerminal() });
  // 設定のniwa.ui。ダイアログはキーバインドと同じ経路でフォーカス中のウィンドウに開く
  const niwaUi: NiwaUiHost = {
    select: (request) =>
      new Promise((resolve) => openUi({ kind: "select", request, onResult: resolve })),
    input: (request) =>
      new Promise((resolve) => openUi({ kind: "input", request, onResult: resolve })),
    confirm: (r) =>
      new Promise((resolve) =>
        openUi({
          kind: "confirm",
          request: {
            title: r.title,
            ...(r.body !== "" ? { description: r.body } : {}),
            danger: r.destructive,
            okLabel: r.confirmLabel,
          },
          onResult: (checked) => resolve(checked !== null),
        }),
      ),
    toast: (request) => toaster.show(app.manager.getFocusedWindowId(), request),
    dialog: (request) => uiDialogs.open(app.manager.getFocusedWindowId(), request),
  };
  /** OSウィンドウを前面へ出す。省略時はフォーカス中のウィンドウ */
  const activateWindow = (windowId?: string | null) => {
    const ref = windowRefs.get(windowId ?? app.manager.getFocusedWindowId());
    if (!ref) return;
    // Windowsでは他のアプリが前面にいると、focus()だけではOSに拒まれて前面へ出ない
    AppInfo.takeForeground();
    ref.focus();
  };
  const notifier = createNotifier({
    showTab: (tabId) => {
      // 閉じたタブの通知なら何もしない
      if (!app.manager.showTab(tabId)) return;
      activateWindow(app.manager.windowIdOfTab(tabId as TabId));
    },
  });
  // 復元が普段どおりに進まなかったことは気づいてもらう必要がある。バックアップから拾った場合は
  // 直前の変更が落ちている可能性があり、読めなかった場合はこの起動のあいだレイアウトを保存しない
  if (persisted.kind === "restored" && persisted.fromBackup) {
    console.error(`[layout] 前回の状態をバックアップから復元しました: ${PERSISTED_BACKUP_FILE}`);
    notifier.send({
      title: "前回の状態をバックアップから復元しました",
      body: `${PERSISTED_FILE}が読めなかったため、1世代前の控えから復元しました`,
    });
  } else if (persisted.kind === "unreadable") {
    console.error(`[layout] 前回の状態を読めないため、保存を止めます: ${persisted.reason}`);
    notifier.send({
      title: "前回の状態を復元できません",
      body: `上書きを防ぐため、この起動ではレイアウトを保存しません: ${persisted.reason}`,
    });
  }
  const appConfig = createAppConfig({
    manager: app.local,
    server: props.remote?.client.call ?? null,
    sendNotification: (n) => notifier.send(n),
    platform: hostPlatform(),
    configDir: AppInfo.configDir(),
    packageEntry: AppInfo.configPackageEntry(),
    detectShellProfiles: hostPlatform() === "win32" ? detectShellProfiles : undefined,
    fileExists: (path) => AppInfo.fileExists(path),
    rememberedValues: createTextRememberedValuesStore({
      read: () => AppInfo.readStateFile(REMEMBERED_VALUES_FILE),
      write: (text) => AppInfo.writeStateFile(REMEMBERED_VALUES_FILE, text),
      log: (message) => console.error(`[commandTemplates] ${message}`),
    }),
    openCommandTemplate: (templateId) => openUi({ kind: "commandTemplate", templateId }),
    ui: niwaUi,
    // CLIの接続先（NIWATERM_SOCKET・NIWATERM_BRIDGE_PORT等）はRust拡張のShellRunが入れる
    getShellRunEnv: () => ({}),
  });
  config = appConfig;
  syncConfigTypes();
  cleanup(appConfig.watch());
  useAppTheme(appConfig);
  // builtin:cwdを`~`へ縮めるときのホーム。WSLのタブはWindows側のホームでは縮まらない
  const wslHomes = createWslHomeResolver({
    platform: hostPlatform(),
    lookup: lookupWslHome,
    onResolved: () => {
      statusBar.refresh();
      sidebarToolbar.refresh();
    },
  });
  const homeDirOf = (ctx: StatusBarContext) =>
    (ctx.boardId !== null
      ? wslHomes.homeOf(app.manager.getBoardFocusedShell(ctx.boardId))
      : undefined) ?? AppInfo.homeDir();
  const statusBar = useStatusBar(app, appConfig, homeDirOf);
  const sidebar = createSidebarState(appConfig);
  const sidebarToolbar = useSidebarToolbar(app, appConfig, homeDirOf);
  // Boardの外のUI部品（ステータスバー・ツールバーのメニューやボタン）を操作した後、端末へ入力を戻す
  const refocusRequest = signal(0);
  const refocusTerminal = () => refocusRequest.set(untracked(refocusRequest) + 1);
  const guiFeatures = createGuiFeatures({
    config: appConfig,
    statusBarOps: statusBar.ops,
    sidebar,
    sendNotification: (n) => notifier.send(n),
    activateWindow,
  });
  useIpcServer(app, props.remote, appConfig, guiFeatures);
  if (props.remote !== null) {
    const remote = props.remote;
    serveGui(remote, {
      ...appConfig.serverHandlers,
      ...guiFeatureHandlers(guiFeatures),
      ...guiNiwaHandlers(
        {
          clipboard: hostClipboard,
          openLinkExternal: (url) => void openUrl(url),
          openCommandTemplate: (templateId) => openUi({ kind: "commandTemplate", templateId }),
          ui: niwaUi,
          isWindowFocused: isFocused,
        },
        // ダイアログの入力の変化。サーバーは知らせを受けないので、呼び出しで返して答えは捨てる
        (method, params) => {
          remote.client.call(method, params).catch((err: unknown) => {
            console.error(`[server] ${method}: ${String(err)}`);
          });
        },
      ),
    });
  }
  const quit = () => {
    app.dispose();
    Application.quit();
  };
  // 閉じ方を決めている間に、もう一度閉じようとしても聞き直さない
  const closing = signal(false);
  /**
   * 利用者がniwatermを閉じようとした。サーバーを止めるか残すかを決めてから終わる。
   * 閉じるのをやめたらfalseを返す
   */
  const requestQuit = async (): Promise<boolean> => {
    const remote = props.remote;
    if (remote === null) {
      quit();
      return true;
    }
    if (untracked(closing)) return false;
    closing.set(true);
    const choice = await decideGuiClose(
      appConfig.resolved().server.onGuiClose,
      () =>
        uiDialogs.open(app.manager.getFocusedWindowId(), {
          kind: "dialog",
          tree: GUI_CLOSE_DIALOG,
          onChange: () => {},
        }).result,
    );
    if (choice === null) {
      closing.set(false);
      return false;
    }
    if (choice === "stop") {
      // 止まるまで待たない。サーバーは答えを返してから保存して止まる
      await remote.client.call(SERVER_SHUTDOWN).catch((err: unknown) => {
        console.error(`[server] サーバーを止められませんでした: ${String(err)}`);
      });
    }
    quit();
    return true;
  };
  // macOSのCmd+Q・アプリのメニューの終了も同じく決めてから終わる
  cleanup(
    Application.on("quitRequest", () => {
      void requestQuit().then((quitting) => {
        if (!quitting) Application.cancelQuitRequest();
      });
    }),
  );
  const keys = useKeybindings(
    app,
    appConfig,
    {
      quit: () => void requestQuit(),
      openUi,
      newWindow: () => app.manager.newWindow(),
      closeWindow: () => {
        const windowId = app.manager.getFocusedWindowId();
        if (windowId === app.manager.mainWindowId) void requestQuit();
        else app.manager.closeWindow(windowId);
      },
    },
    statusBar.ops,
    sidebar,
  );
  const onFocusChange = (windowId: string, focused: boolean) => {
    const key = windowId === app.manager.mainWindowId ? "main" : windowId;
    if (focused) {
      focusedWindows.add(key);
      // id省略の操作（CLI・キーバインド）の対象をこのウィンドウにし、見えているタブのベルの印を消す
      app.focusWindow(windowId);
    } else {
      focusedWindows.delete(key);
      keys.reset();
    }
  };
  const ready = useStartupLayouts(app, appConfig, (n) => notifier.send(n));
  const appearance = appConfig.appearance;
  // タイトルバーを隠すと、移動はサイドバーのツールバーのドラッグで行う
  const titleBarHidden = () => appearance().titleBar === "hidden";
  // Windowsはタイトルバーを隠してもOSのウィンドウ操作ボタンが右上へ残り、タイルに重なる。
  // ボタンを消す手段は枠ごと外すことしかないため、枠なしにしてリサイズの取っ手を自前で置く
  const frameless = () => titleBarHidden() && hostPlatform() === "win32";
  const background = () => backgroundLayerOf(appearance().backgroundImage);
  const backgroundGradient = () => {
    const layer = background();
    return layer?.kind === "gradient" ? layer.css : null;
  };
  const backgroundSrc = () => {
    const layer = background();
    return layer?.kind === "image" ? layer.src : null;
  };
  return (
    <Each of={app.windows()}>
      {(windowId) => {
        const isMain = () => windowId() === app.manager.mainWindowId;
        const windowRef = signal<WindowRef | null>(null);
        cleanup(() => {
          const ref = untracked(windowRef);
          for (const [id, r] of windowRefs) if (r === ref) windowRefs.delete(id);
        });
        // 中身はOSのウィンドウが出てから描く。開く途中では、一時ウィンドウはメインウィンドウの大きさで、
        // 前回の位置と大きさを復元するメインウィンドウはタイトルバーの分だけ高い大きさで一度並ぶため、
        // 先に描くとターミナルがその大きさでPTYを起動し、直後にリサイズしてしまう
        const shown = () => windowRef()?.state() != null;
        return (
          <Window
            // メインウィンドウのidは固定にする。nsh.jsonの`window.restoreBounds`により、nshがこのidで
            // 位置と大きさを覚え、次の起動では今のディスプレイに収めて同じ場所に開く。
            // 復元はパッケージ版だけで効く（nsh 0.9.0の`nsh run`の開発ホストは、保存はするが復元しない）
            id={isMain() ? "main" : windowId()}
            defaultSize={isMain() ? undefined : newWindowSize()}
            title={variant}
            // 隠したときは、ウィンドウ操作ボタンをサイドバーのツールバーの高さの中央に置く
            titleBar={
              titleBarHidden()
                ? { style: "hidden", height: SIDEBAR_TOOLBAR_HEIGHT }
                : { style: "default" }
            }
            frame={frameless() ? "none" : "default"}
            // メインウィンドウの閉じるボタンでは、サーバーの扱いを決めてから閉じる
            closeOnPress={!isMain()}
            onClosePress={() => {
              if (isMain()) void requestQuit();
            }}
            // 背景を透かすときは、ウィンドウ自体を透明にして地はwindowトークンで塗る
            transparent={appearance().backgroundOpacity < 1}
            ref={(ref) => {
              windowRef.set(ref);
              windowRefs.set(windowId(), ref);
            }}
            onFocusChange={(e) => onFocusChange(windowId(), e.focused)}
            onOpenChange={(e) => {
              if (e.open) return;
              // メインウィンドウを閉じたら、状態を保存して終える。一時ウィンドウは中身ごと捨てる
              if (windowId() === app.manager.mainWindowId) quit();
              else app.manager.closeWindow(windowId());
            }}
          >
            <View
              class="flex-1 bg-window"
              style={
                backgroundGradient() ? { backgroundImage: backgroundGradient() ?? "" } : undefined
              }
            >
              <If when={backgroundSrc()}>
                {(src) => (
                  <Image
                    src={src()}
                    class="absolute inset-0"
                    style={{ objectFit: "cover", pointerEvents: "none" }}
                    onError={(e) =>
                      console.error(`[appearance] 背景画像を読めませんでした: ${e.message}`)
                    }
                  />
                )}
              </If>
              <View class="flex-1">
                <If when={ready() && shown()}>
                  {() => (
                    <BoardView
                      app={app.forWindow(windowId())}
                      windowId={windowId()}
                      fontSize={() => appearance().fontSize}
                      lineHeight={() => appearance().lineHeight}
                      fontFamily={() => appearance().fontFamily}
                      holdInput={keys.awaiting}
                      shellProfiles={() => appConfig.resolved().shellProfiles}
                      applyStartupLayout={
                        props.remote === null
                          ? undefined
                          : (input) =>
                              props.remote!.client.call(
                                APPLY_STARTUP_LAYOUT,
                                input,
                              ) as Promise<ApplyAndBindStartupLayoutResult>
                      }
                      config={appConfig}
                      sidebarVisible={sidebar.visible}
                      sidebarView={sidebar.view}
                      sidebarWidth={sidebar.width}
                      onResizeSidebar={(width) => sidebar.setWidth(width)}
                      sidebarCollapsed={sidebar.collapsedWorkspaces}
                      onToggleSidebarCollapsed={(id) => sidebar.toggleWorkspaceCollapsed(id)}
                      onSelectSidebarView={(id) => sidebar.show(id)}
                      sidebarToolbar={{
                        state: sidebarToolbar,
                        onRefocus: refocusTerminal,
                        onAction: (action) => keys.runAction(action),
                        windowDrag: titleBarHidden,
                        // macOSはウィンドウ操作ボタンがツールバーの左端へ重なる
                        controlsInset: () =>
                          titleBarHidden() ? (windowRef()?.titleBar().left ?? 0) : 0,
                      }}
                      runAction={(action) => keys.runAction(action)}
                      refocusRequest={refocusRequest}
                      uiRequest={() => {
                        const pending = uiRequest();
                        return pending?.windowId === windowId() ? pending.request : null;
                      }}
                      onUiRequestTaken={() => uiRequest.set(null)}
                      onHeldKey={keys.heldKey}
                      browserKeys={keys}
                    />
                  )}
                </If>
              </View>
              <StatusBar
                state={statusBar}
                mode={() => (keys.awaiting() ? "prefix" : "normal")}
                onRefocus={refocusTerminal}
              />
              <If when={frameless()}>{() => <WindowResizeEdges />}</If>
              <uiDialogs.View windowId={windowId()} />
              <toaster.View windowId={windowId()} />
            </View>
          </Window>
        );
      }}
    </Each>
  );
}

// サーバーへ繋ぎ（いなければ起動し）、モデルの今の状態を受け取ってから描き始める
const serverLog = (message: string) => console.log(`[server] ${message}`);
connectOrLaunchServer({
  specifiedSocket: () => AppInfo.serverSocket() ?? null,
  defaultSocket: () => AppInfo.defaultServerSocket(),
  launch: (socket) => AppInfo.launchServer(socket),
  connect: (socket) => connectRemoteModel(socket, serverLog),
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log: serverLog,
}).then(
  (remote) => mount(() => <App remote={remote} />),
  (err: unknown) => {
    // モデルも端末もサーバーにあるので、繋げなければ何も描けない
    console.error(`[server] サーバーへ繋げません: ${String(err)}`);
    Application.quit();
  },
);
