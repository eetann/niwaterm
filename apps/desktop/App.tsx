import type { StatusBarContext } from "@niwaterm/config";
import {
  cleanup,
  effect,
  Image,
  mount,
  openUrl,
  setColorScheme,
  setTheme,
  signal,
  untracked,
  View,
} from "nsh";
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
import { colorSchemeFor, themeFromAppearance } from "./theme/app-theme";
import { backgroundLayerOf } from "./theme/background";
import { themeRevision } from "./ui/icons";
import { StatusBar, useStatusBar } from "./ui/status-bar";
import { createSidebarState } from "./ui/sidebar-state";
import { SIDEBAR_TOOLBAR_HEIGHT, useSidebarToolbar } from "./ui/sidebar-toolbar";
import { WindowResizeEdges } from "./ui/window-resize-edges";
import { guiFeatureHandlers } from "../../packages/core/gui-features";
import { guiNiwaHandlers } from "../../packages/core/gui-niwa";
import { decideGuiClose, GUI_CLOSE_DIALOG } from "./server/gui-close";
import {
  closeRemoteAccess,
  openRemoteAccess,
  type RemoteAccessOps,
  setServerAutostart,
} from "./server/remote-access";
import { connectOrLaunchServer } from "./server/server-launch";
import { type ServerClient, stopOutdatedServer, tcpTarget } from "./server/server-client";
import { SERVER_SHUTDOWN } from "../../packages/protocol/src/lifecycle";
import { CONFIG_METHODS } from "../../packages/core/config-remote";
import { HOSTS_FILE } from "../../packages/core/remote-hosts";
import { createHostsState, type HostsState, LOCAL_HOST_ID } from "./server/hosts-state";
import { HostOverlay } from "./ui/host-overlay";
import { setRemoteHostContextSource } from "./server/host-context";
import { IPC_REQUEST } from "../../packages/protocol/src/ipc";
import type { LayoutListEntry } from "../../packages/core/layout-presets";
import { createTunnelUrlMapper, type TunnelUrlMapper } from "../../packages/core/localhost-tunnel";
import { createGuestSync } from "./server/guest-sync";
import { buildGuestConfigPayload } from "../../packages/core/guest-config";
import type { SidebarHosts } from "./layout/SidebarHosts";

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
      const scheme = colorSchemeFor(config.resolved().appearance.background);
      untracked(() => setColorScheme(scheme));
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
 * 手元の設定の関数を動かす呼び出し。接続先を見ている間は、接続先が手元の設定を受け取っていれば接続先へ送る。
 * 受け取っていなければ送らない（自分のPCのサーバーで動かすと、`niwa.*`が自分のPCのモデルを触るため）
 */
const LOCAL_ONLY_CONFIG_METHODS: ReadonlySet<string> = new Set([
  CONFIG_METHODS.keybindRun,
  CONFIG_METHODS.hoverButtonsRun,
  CONFIG_METHODS.customViewRun,
  CONFIG_METHODS.selectionMenuRun,
  CONFIG_METHODS.commandTemplateSubmit,
  CONFIG_METHODS.componentRun,
]);

/** 前に通してから`ms`経つまでfalseを返す（同じ知らせを続けて何度も出さない） */
function createThrottle(ms: number): () => boolean {
  let last = Number.NEGATIVE_INFINITY;
  return () => {
    const now = Date.now();
    if (now - last < ms) return false;
    last = now;
    return true;
  };
}

/** サイドバーのホストのタブへ渡すもの */
function sidebarHostsOf(
  hosts: HostsState,
  actions: Pick<SidebarHosts, "onConnectNew" | "onRename" | "onRemove" | "onDisconnect">,
): SidebarHosts {
  return {
    tabs: () =>
      hosts.entries().map((e) => ({
        id: e.id,
        name: e.name,
        status: e.status,
        local: e.id === LOCAL_HOST_ID,
      })),
    displayedId: hosts.displayedId,
    saved: () => hosts.saved().map(({ id, name, address }) => ({ id, name, address })),
    onSelect: (id) => hosts.display(id),
    onConnectSaved: (id) => hosts.connectSaved(id),
    onRetry: (id) => hosts.retryNow(id),
    ...actions,
  };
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
 * `local`は自分のPCのサーバーへの接続。モデルと端末はサーバーが持ち、GUIはその状態を描いて操作を送る。
 * 状態の保存・復元もサーバーが行う（ADR 0011）。接続先のホストのサーバーへも同時に繋げ、
 * メインウィンドウには表示中のホストのものを描く
 */
function App(props: {
  local: RemoteModelConnection;
  reconnectLocal: () => Promise<RemoteModelConnection>;
  replacedServer: boolean;
}) {
  // 設定はアプリの状態の後に作るので、呼ばれた時点のものを引く
  let config: AppConfig | null = null;
  /**
   * ホスト`hostId`のモデルのウィンドウ`windowId`がOSのウィンドウとしてフォーカスを持つか。
   * 接続先のホストは、表示中ならメインウィンドウだけがOSのウィンドウ（メインウィンドウ）に出ている
   */
  const isFocusedOn = (hostId: string, windowId: string): boolean => {
    if (hostId === LOCAL_HOST_ID) {
      return focusedWindows.has(
        windowId === untracked(hosts.local).manager.mainWindowId ? "main" : windowId,
      );
    }
    const session = untracked(() => hosts.sessionOf(hostId));
    return (
      untracked(hosts.displayedId) === hostId &&
      windowId === session?.app.manager.mainWindowId &&
      focusedWindows.has("main")
    );
  };
  const serverLog = (message: string) => console.log(`[server] ${message}`);
  const hosts: HostsState = createHostsState({
    local: { initial: props.local, reconnect: props.reconnectLocal },
    connectRemote: (address) => connectRemoteModel(tcpTarget(address), serverLog),
    createApp: (hostId, connection) =>
      createRemoteAppState({
        connection,
        getMaxScrollback: () => (config?.resolved().terminal ?? resolveTerminal(null)).scrollback,
        isWindowFocused: (windowId) => isFocusedOn(hostId, windowId),
        // 切れたら繋ぎ直す（hosts-state.ts）。繋ぎ直せるまで最後の画面に幕をかける
        onDisconnected: () => {},
        log: (message) => serverLog(`${hostId}: ${message}`),
      }),
    onLocalServerExited: (reason) => {
      // モデルも端末もサーバーにあるので、止めたサーバーなしでは何もできない
      console.log(`[server] サーバーが止まったので終わります（${reason}）`);
      Application.quit();
    },
    readHosts: () => AppInfo.readStateFile(HOSTS_FILE),
    writeHosts: (text) => AppInfo.writeStateFile(HOSTS_FILE, text),
    log: serverLog,
  });
  cleanup(() => hosts.dispose());
  /** 表示中のホストのアプリの状態。キー割り当て・ステータスバーなどはこれを触る */
  const app: AppStates = hosts.displayed;
  /** 自分のPCのサーバーへの呼び出し。サーバーの停止・待ち受けの開け閉めは自分のPCのものだけ */
  const callLocal = (method: string, params?: unknown): Promise<unknown> => {
    const session = untracked(() => hosts.sessionOf(LOCAL_HOST_ID));
    if (!session) return Promise.reject(new Error("サーバーへ繋がっていません"));
    return session.remote.client.call(method, params);
  };
  /** 表示中の接続先のホストの`server.status`。自分のPCを見ている・聞けなかったならnull */
  const displayedRemoteStatus = () => {
    if (untracked(hosts.isLocalDisplayed)) return null;
    return untracked(() => hosts.sessionOf(hosts.displayedId()))?.remote.status ?? null;
  };
  /** 接続ごとの`localhost`の中継。繋ぎ直したら開き直す */
  const tunnelUrls = new WeakMap<object, TunnelUrlMapper>();
  const tunnelUrlsOf = (client: ServerClient): TunnelUrlMapper => {
    const cached = tunnelUrls.get(client);
    if (cached) return cached;
    const created = createTunnelUrlMapper((port) => {
      try {
        return client.openTunnel(port);
      } catch (err) {
        console.error(`[tunnel] ${String(err)}`);
        return null;
      }
    });
    tunnelUrls.set(client, created);
    return created;
  };
  setRemoteHostContextSource(() => {
    const status = displayedRemoteStatus();
    const client = untracked(() => hosts.sessionOf(hosts.displayedId()))?.remote.client;
    if (!status?.platform || !client) return null;
    return {
      tunnelUrls: tunnelUrlsOf(client),
      platform: status.platform,
      appVariant: status.appVariant,
      homeDir: status.homeDir ?? null,
      // `niwa layout list`と同じ答えを、接続先のサーバーに聞く
      listLayouts: async (cwd) => {
        const answer = (await hosts.callDisplayed(IPC_REQUEST, {
          method: "GET",
          path: "/layouts",
          query: cwd === null ? {} : { cwd },
          headers: {},
          body: "",
        })) as { status: number; body?: string };
        const parsed = JSON.parse(answer.body ?? "{}") as { layouts?: LayoutListEntry[] };
        if (answer.status !== 200 || !Array.isArray(parsed.layouts)) {
          throw new Error(`layouts: unexpected status ${answer.status}`);
        }
        return parsed.layouts;
      },
    };
  });
  /** 最後にフォーカスを持ったOSのウィンドウ。ダイアログ・トーストはここに出す */
  const lastFocusedWindow = signal<string | null>(null);
  /** ダイアログ・トーストを出すOSのウィンドウ（BoardViewへ渡すウィンドウid） */
  const uiWindowId = (): string =>
    untracked(lastFocusedWindow) ?? untracked(hosts.local).manager.mainWindowId;
  setCopiedWindowSource(uiWindowId);
  // キーバインド・設定に頼まれたダイアログと、それを開くウィンドウ（頼まれた時点でフォーカスしていたもの）
  const uiRequest = signal<{ windowId: string; request: UiRequest } | null>(null);
  const openUi = (request: UiRequest) => {
    const pending = untracked(uiRequest);
    if (pending) cancelUiRequest(pending.request);
    uiRequest.set({ windowId: uiWindowId(), request });
  };
  const toaster = createToaster();
  if (props.replacedServer) {
    toaster.show(uiWindowId(), {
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
    toast: (request) => toaster.show(uiWindowId(), request),
    dialog: (request) => uiDialogs.open(uiWindowId(), request),
  };
  /** OSウィンドウを前面へ出す。省略時はフォーカス中のウィンドウ */
  const activateWindow = (windowId?: string | null) => {
    // 接続先のホストのウィンドウはメインウィンドウに出ている
    const ref =
      windowRefs.get(windowId ?? uiWindowId()) ??
      windowRefs.get(untracked(hosts.local).manager.mainWindowId);
    if (!ref) return;
    // Windowsでは他のアプリが前面にいると、focus()だけではOSに拒まれて前面へ出ない
    AppInfo.takeForeground();
    ref.focus();
  };
  const notifier = createNotifier({
    showTab: (tabId, hostId) => {
      const id = hostId ?? LOCAL_HOST_ID;
      const target = untracked(() => hosts.sessionOf(id))?.app;
      // 閉じたタブ・切断したホストの通知なら何もしない
      if (!target?.manager.showTab(tabId)) return;
      hosts.display(id);
      activateWindow(id === LOCAL_HOST_ID ? target.manager.windowIdOfTab(tabId as TabId) : null);
    },
  });
  const warnLocalOnly = createThrottle(5000);
  /** `@niwaterm/config`のソースの置き場所。接続先も自分のものを持っているので送らない */
  const configPackageDirs = (() => {
    const entry = AppInfo.configPackageEntry()?.replace(/\\/gu, "/");
    return entry ? [entry.slice(0, entry.lastIndexOf("/"))] : [];
  })();
  // 接続先へ手元の設定を送り、接続先のモデルで手元の設定の関数を動かす（packages/core/guest-config.ts）
  const guestSync = createGuestSync({
    payload: () => {
      const loaded = config;
      if (!loaded) return { ok: false, error: "設定をまだ読んでいません" };
      return buildGuestConfigPayload(
        AppInfo.configDir(),
        loaded.configFile,
        untracked(loaded.configFiles),
        (path) => AppInfo.readTextFile(path),
        configPackageDirs,
      );
    },
    log: (message) => console.log(`[guest config] ${message}`),
  });
  /** 表示中の接続先が手元の設定を受け取り済みなら、その接続 */
  const guestTarget = () => {
    if (untracked(hosts.isLocalDisplayed)) return null;
    const client = untracked(() => hosts.sessionOf(hosts.displayedId()))?.remote.client;
    return client && untracked(() => guestSync.ready(client)) ? client : null;
  };
  const appConfig = createAppConfig({
    server: (method, params) => {
      // 接続先のリンクは手元のブラウザで開く。手元の設定のハンドラは手元のモデルを触り、
      // 接続先のタイルのidで手元の別のタイルにブラウザタブを開いてしまうため
      if (!untracked(hosts.isLocalDisplayed) && method === CONFIG_METHODS.linkOpen) {
        const url = (params as { event?: { url?: unknown } } | null)?.event?.url;
        if (typeof url === "string") void openUrl(url);
        return Promise.resolve(null);
      }
      // 手元の設定を受け取った接続先では、関数を接続先のモデルで動かす
      const guest = guestTarget();
      if (guest) return guest.call(method, params);
      if (!untracked(hosts.isLocalDisplayed) && LOCAL_ONLY_CONFIG_METHODS.has(method)) {
        if (warnLocalOnly()) {
          toaster.show(uiWindowId(), {
            title: "接続先では設定の関数を使えません",
            body: "接続先がこのPCの設定を読めていません（接続先のniwatermが古い・設定に誤りがあるなど）。組み込みのアクションは使えます",
            tone: "warning",
            duration: 5000,
          });
        }
        return Promise.reject(new Error("接続先では設定の関数を使えません"));
      }
      return callLocal(method, params);
    },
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
  // 手元の設定を読み直したら、接続先へも送り直す
  effect(() => {
    appConfig.configFiles();
    untracked(() => guestSync.resend());
  });
  syncConfigTypes();
  cleanup(appConfig.watch());
  useAppTheme(appConfig);
  // builtin:cwdを`~`へ縮めるときのホーム。WSLのタブはWindows側のホームでは縮まらない
  const wslHomes = createWslHomeResolver({
    platform: hostPlatform(),
    lookup: lookupWslHome,
    log: (message) => console.error(`[wsl] ${message}`),
    onResolved: () => {
      statusBar.refresh();
      sidebarToolbar.refresh();
    },
  });
  const homeDirOf = (ctx: StatusBarContext) => {
    // 接続先のタブのcwdは、接続先のホームで縮める
    const remote = displayedRemoteStatus();
    if (remote) return remote.homeDir ?? "";
    return (
      (ctx.boardId !== null
        ? wslHomes.homeOf(app.manager.getBoardFocusedShell(ctx.boardId))
        : undefined) ?? AppInfo.homeDir()
    );
  };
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
  hosts.serveGui((hostId, session) => {
    if (hostId !== LOCAL_HOST_ID) guestSync.send(hostId, session.remote.client);
    return {
      ...appConfig.serverHandlers,
      ...guiFeatureHandlers({
        ...guiFeatures,
        // 押したときに通知元のホストのタブを出せるよう、どのホストからの通知かを添える
        sendNotification: (n) => notifier.send(n, hostId === LOCAL_HOST_ID ? undefined : hostId),
      }),
      ...guiNiwaHandlers(
        {
          clipboard: hostClipboard,
          openLinkExternal: (url) => void openUrl(url),
          openCommandTemplate: (templateId) => openUi({ kind: "commandTemplate", templateId }),
          ui: niwaUi,
          isWindowFocused: (windowId) => isFocusedOn(hostId, windowId),
        },
        // ダイアログの入力の変化。サーバーは知らせを受けないので、呼び出しで返して答えは捨てる
        (method, params) => {
          session.remote.client.call(method, params).catch((err: unknown) => {
            console.error(`[server] ${method}: ${String(err)}`);
          });
        },
      ),
    };
  });
  const quit = () => {
    hosts.dispose();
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
        uiDialogs.open(uiWindowId(), {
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
      await callLocal(SERVER_SHUTDOWN).catch((err: unknown) => {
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
    call: callLocal,
    toast: (request) => toaster.show(uiWindowId(), request),
  };
  /** 接続先のアドレスを聞いて繋ぐ */
  const connectNewHost = (value = "") => {
    openUi({
      kind: "input",
      request: {
        prompt: "別の端末に接続",
        description:
          "ホストPCで「niwa server remote open」を実行し、表示されたアドレスを入れてください（例: my-desktop:47321）",
        value,
        placeholder: "ホスト名かTailscaleのIP:ポート",
      },
      onResult: (address) => {
        if (address === null || address.trim() === "") return;
        const error = hosts.connect(address);
        if (error === null) return;
        toaster.show(uiWindowId(), {
          title: "接続先を足せません",
          body: error,
          tone: "warning",
          duration: 5000,
        });
        connectNewHost(address);
      },
    });
  };
  const sidebarHosts = sidebarHostsOf(hosts, {
    onConnectNew: () => connectNewHost(),
    onRename: (hostId, current) =>
      openUi({
        kind: "input",
        request: { prompt: "接続先の名前", description: "", value: current, placeholder: current },
        onResult: (name) => {
          if (name !== null) hosts.rename(hostId, name);
        },
      }),
    onRemove: (hostId, name) =>
      openUi({
        kind: "confirm",
        request: {
          title: `${name}を接続先から削除しますか？`,
          description:
            "切断して、前に繋いだ端末の一覧からも消します。ホストPCのタブはそのまま残ります",
          danger: true,
          okLabel: "削除",
        },
        onResult: (checked) => {
          if (checked === null) return;
          guestSync.forget(hostId);
          hosts.remove(hostId);
        },
      }),
    onDisconnect: (hostId) => {
      guestSync.forget(hostId);
      hosts.disconnect(hostId);
    },
  });
  const keys = useKeybindings(
    app,
    appConfig,
    {
      quit: () => void requestQuit(),
      openUi,
      newWindow: () => app.manager.newWindow(),
      closeWindow: () => {
        const windowId = uiWindowId();
        const local = untracked(hosts.local);
        if (windowId === local.manager.mainWindowId) void requestQuit();
        else local.manager.closeWindow(windowId);
      },
      openRemoteAccess: () => void openRemoteAccess(remoteAccess),
      closeRemoteAccess: () => void closeRemoteAccess(remoteAccess),
      setServerAutostart: (enabled) => void setServerAutostart(remoteAccess, enabled),
    },
    statusBar.ops,
    sidebar,
  );
  const onFocusChange = (windowId: string, focused: boolean) => {
    const local = untracked(hosts.local);
    const isMain = windowId === local.manager.mainWindowId;
    const key = isMain ? "main" : windowId;
    if (focused) {
      focusedWindows.add(key);
      lastFocusedWindow.set(windowId);
      // id省略の操作（CLI・キーバインド）の対象をこのウィンドウにし、見えているタブのベルの印を消す。
      // メインウィンドウに接続先を出しているときは、そのホストのメインウィンドウを対象にする
      if (isMain && !untracked(hosts.isLocalDisplayed)) {
        app.focusWindow(app.manager.mainWindowId);
      } else {
        local.focusWindow(windowId);
      }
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
    <Each of={hosts.local().windows()}>
      {(windowId) => {
        const isMain = () => windowId() === hosts.local().manager.mainWindowId;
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
              const local = untracked(hosts.local);
              if (windowId() === local.manager.mainWindowId) quit();
              else local.manager.closeWindow(windowId());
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
                    // 表示するホストを替えたとき・繋ぎ直したときは作り直す（別のサーバーのモデルを描くため）
                    <Each of={[isMain() ? hosts.displayedKey() : hosts.keyOf(LOCAL_HOST_ID)]}>
                      {() => (
                        <BoardView
                          app={untracked(() =>
                            isMain()
                              ? app.forWindow(app.manager.mainWindowId)
                              : hosts.local().forWindow(windowId()),
                          )}
                          windowId={windowId()}
                          fontSize={() => appearance().fontSize}
                          lineHeight={() => appearance().lineHeight}
                          fontFamily={() => appearance().fontFamily}
                          holdInput={keys.awaiting}
                          shellProfiles={() => appConfig.resolved().shellProfiles}
                          applyStartupLayout={(input) =>
                            hosts.callDisplayed(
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
                          sidebarHosts={isMain() ? sidebarHosts : undefined}
                        />
                      )}
                    </Each>
                  )}
                </If>
                <If
                  when={
                    isMain() && hosts.displayedEntry().status !== "connected"
                      ? hosts.displayedEntry()
                      : null
                  }
                >
                  {(entry) => (
                    <HostOverlay
                      state={entry}
                      local={entry().id === LOCAL_HOST_ID}
                      inset={() => (sidebar.visible() ? sidebar.width() : 0)}
                      onRetry={() => hosts.retryNow(entry().id)}
                      onBackToLocal={() => hosts.display(LOCAL_HOST_ID)}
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
const bootLog = (message: string) => console.log(`[server] ${message}`);
const connectLocal = () =>
  connectOrLaunchServer({
    specifiedSocket: () => AppInfo.serverSocket() ?? null,
    defaultSocket: () => AppInfo.defaultServerSocket(),
    launch: (socket) => AppInfo.launchServer(socket),
    connect: (socket) =>
      connectRemoteModel(socket, bootLog, AppInfo.serverExecutableStamp() ?? null),
    stopOutdated: (socket) => stopOutdatedServer(socket, bootLog),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: bootLog,
  });
connectLocal().then(
  ({ connection, replaced }) =>
    mount(() => (
      <App
        local={connection}
        // 落ちたサーバーは起動し直して繋ぐ
        reconnectLocal={() => connectLocal().then((c) => c.connection)}
        replacedServer={replaced}
      />
    )),
  (err: unknown) => {
    // モデルも端末もサーバーにあるので、繋げなければ何も描けない
    console.error(`[server] サーバーへ繋げません: ${String(err)}`);
    Application.quit();
  },
);
