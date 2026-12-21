import type { StatusBarContext } from "@niwaterm/config";
import { cleanup, effect, Image, mount, openUrl, setTheme, signal, untracked, View } from "nsh";
import { Application, displays, Window, type WindowRef } from "nsh/desktop";
import { AppInfo } from "niwaterm-native";
import {
  APPLY_STARTUP_LAYOUT,
  type ApplyAndBindStartupLayoutResult,
} from "../../packages/core/board-startup";
import { resolveTerminal } from "../../packages/core/config-resolve";
import { defaultWindowFrame } from "../../packages/core/window-frame";
import { createMemoryRememberedValuesStore } from "../../packages/core/command-templates";
import { createWslHomeResolver } from "../../packages/core/wsl-home";
import { lookupWslHome } from "./terminal/wsl-home-lookup";
import type { TabId } from "../../packages/core/tile-layout";
import { createAppConfig, hostClipboard, type AppConfig } from "./config/app-config";
import { createGuiFeatures } from "./ipc/app-ipc";
import { createNotifier } from "./ui/notifier";
import { setCopiedWindowSource } from "./terminal/clipboard";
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
import type { AppStates } from "./layout/app-state";
import { BoardView } from "./layout/BoardView";
import { detectShellProfiles } from "./terminal/shell-profiles";
import { setTerminalColors } from "./terminal/session";
import { themeFromAppearance } from "./theme/app-theme";
import { backgroundLayerOf } from "./theme/background";
import { themeRevision } from "./ui/icons";
import { StatusBar, useStatusBar } from "./ui/status-bar";
import { createSidebarState } from "./ui/sidebar-state";
import { SIDEBAR_TOOLBAR_HEIGHT, useSidebarToolbar } from "./ui/sidebar-toolbar";
import { WindowResizeEdges } from "./ui/window-resize-edges";
import { guiFeatureHandlers } from "../../packages/core/gui-features";
import { guiNiwaHandlers } from "../../packages/core/gui-niwa";
import type { Handler } from "../../packages/protocol/src/rpc";
import { decideGuiClose, GUI_CLOSE_DIALOG } from "./server/gui-close";
import { closeRemoteAccess, openRemoteAccess, type RemoteAccessOps } from "./server/remote-access";
import { connectOrLaunchServer } from "./server/server-launch";
import { stopOutdatedServer } from "./server/server-client";
import { SERVER_SHUTDOWN } from "../../packages/protocol/src/lifecycle";

const variant = AppInfo.variant();

/** フォーカスのあるOSウィンドウ。メインウィンドウは開いた直後に前面へ出るので、入れた状態から始める */
const focusedWindows = new Set<string>(["main"]);

/** 開いているOSウィンドウ。キーはWindowManagerのウィンドウid */
const windowRefs = new Map<string, WindowRef>();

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

/** サーバーから回ってくるGUIの機能の呼び出しに答え始める */
function serveGui(remote: RemoteModelConnection, handlers: Record<string, Handler>): void {
  remote.serveGui(handlers).catch((err: unknown) => {
    // 名乗れなくても描画と入力は使える。CLIのフォント・通知などGUIの機能だけが使えない
    console.error(`[server] GUIとして名乗れませんでした: ${String(err)}`);
  });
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

/**
 * `remote`はサーバーへの接続。モデルと端末はサーバーが持ち、GUIはその状態を描いて操作を送る。
 * 状態の保存・復元もサーバーが行う（ADR 0011）
 */
function App(props: { remote: RemoteModelConnection; replacedServer: boolean }) {
  const remote = props.remote;
  // 設定はアプリの状態の後に作るので、呼ばれた時点のものを引く
  let config: AppConfig | null = null;
  const isFocused = (windowId: string) =>
    focusedWindows.has(windowId === app.manager.mainWindowId ? "main" : windowId);
  const app: AppStates = createRemoteAppState({
    connection: remote,
    getMaxScrollback: () => (config?.resolved().terminal ?? resolveTerminal(null)).scrollback,
    isWindowFocused: isFocused,
    onDisconnected: (error) => {
      // モデルも端末もサーバーにあるので、繋がっていないGUIでは何もできない
      const exiting = remote.exiting();
      if (exiting !== null) {
        console.log(`[server] サーバーが止まったので終わります（${exiting.reason}）`);
      } else {
        console.error(`[server] ${error}`);
      }
      Application.quit();
    },
    log: (message) => console.log(`[server] ${message}`),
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
  if (props.replacedServer) {
    toaster.show(app.manager.getFocusedWindowId(), {
      title: "古いサーバーを止めて起動し直しました",
      body: "アプリを更新する前のサーバーが動いていたため、タブはレイアウトから作り直しています",
      tone: "info",
      duration: 8000,
    });
  }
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
  const appConfig = createAppConfig({
    server: remote.client.call,
    sendNotification: (n) => notifier.send(n),
    platform: hostPlatform(),
    configDir: AppInfo.configDir(),
    packageEntry: AppInfo.configPackageEntry(),
    detectShellProfiles: hostPlatform() === "win32" ? detectShellProfiles : undefined,
    fileExists: (path) => AppInfo.fileExists(path),
    // コマンドテンプレートの入力値はサーバーが覚える（入力値を確かめて送る文字列を作るのはサーバー）
    rememberedValues: createMemoryRememberedValuesStore(),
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
  const remoteAccess: RemoteAccessOps = {
    confirm: ({ title, description, okLabel }) =>
      new Promise((resolve) =>
        openUi({
          kind: "confirm",
          request: { title, description, okLabel },
          onResult: (checked) => resolve(checked !== null),
        }),
      ),
    call: remote.client.call,
    toast: (request) => toaster.show(app.manager.getFocusedWindowId(), request),
  };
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
      openRemoteAccess: () => void openRemoteAccess(remoteAccess),
      closeRemoteAccess: () => void closeRemoteAccess(remoteAccess),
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
                <If when={shown()}>
                  {() => (
                    <BoardView
                      app={app.forWindow(windowId())}
                      windowId={windowId()}
                      fontSize={() => appearance().fontSize}
                      lineHeight={() => appearance().lineHeight}
                      fontFamily={() => appearance().fontFamily}
                      holdInput={keys.awaiting}
                      shellProfiles={() => appConfig.resolved().shellProfiles}
                      applyStartupLayout={(input) =>
                        remote.client.call(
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
  connect: (socket) =>
    connectRemoteModel(socket, serverLog, AppInfo.serverExecutableStamp() ?? null),
  stopOutdated: (socket) => stopOutdatedServer(socket, serverLog),
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log: serverLog,
}).then(
  ({ connection, replaced }) => mount(() => <App remote={connection} replacedServer={replaced} />),
  (err: unknown) => {
    // モデルも端末もサーバーにあるので、繋げなければ何も描けない
    console.error(`[server] サーバーへ繋げません: ${String(err)}`);
    Application.quit();
  },
);
