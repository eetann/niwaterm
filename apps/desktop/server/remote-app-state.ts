// サーバー（ADR 0011）のモデルを描くアプリの状態。モデルはサーバーが持ち、ここは`model.subscribe`・
// `model.changed`で届いた状態から描画に要る形（`LayoutView`）を作り、操作を`model.call`で送る。
//
// 端末はタブの`terminalId`ごとに複製（ADR 0012）を持つ。入力・コピーモード・スクロール・マウスは複製で行い、
// サーバーへ送るのは入力のバイト列と大きさだけ。表に出ていないBoardのタブは状態に載らないので、その複製は外す

import { isServerOutdated, OutdatedServerError } from "./server-launch";
import { batch, signal, type Signal } from "nsh";
import {
  createModelReader,
  listWindowsOf,
  type ModelSnapshot,
  windowIdOfTab,
} from "../../../packages/core/remote-model";
import type { TerminalSession } from "../../../packages/core/terminal-session";
import type { TabId } from "../../../packages/core/tile-layout";
import type { WindowId } from "../../../packages/core/window-manager";
import type { AppRenderState } from "../../../packages/core/workspace-manager";
import {
  type AppState,
  type AppStates,
  EMPTY_VIEW,
  type LayoutView,
  sameJson,
  toView,
} from "../layout/app-state";
import {
  GUI_WRITE_METHODS,
  type GuiTerminalMethods,
  type GuiWindowManager,
  type GuiWorkspaceManager,
  type GuiWriteMethods,
} from "../layout/gui-manager";
import { copyToClipboard } from "../terminal/clipboard";
import { createReplicaSession } from "../terminal/session";
import {
  SERVER_EXITING,
  SERVER_STATUS,
  type ServerExitingParams,
  serverExitingOf,
  type ServerStatus,
} from "../../../packages/protocol/src/lifecycle";
import type { Handler } from "../../../packages/protocol/src/rpc";
import { connectServer, type ServerClient } from "./server-client";

export interface RemoteAppStateOptions {
  connection: RemoteModelConnection;
  /** 複製のスクロールバックの行数の上限（設定のterminal.scrollback） */
  getMaxScrollback(): number;
  /** OSウィンドウにフォーカスがあるか。あるあいだは画面に出ているタブのベルの印を既読として消す */
  isWindowFocused?: (windowId: WindowId) => boolean;
  /** サーバーとの接続が切れた */
  onDisconnected(error: string): void;
  log(message: string): void;
}

/** 複製を作るまでの空の画面の大きさ。最初のスナップショットで正本の大きさになる */
const PLACEHOLDER_SIZE = { cols: 80, rows: 24 };

/** サーバーの端末1つぶんの複製。attachが済むまでは`session`がnull */
interface Replica {
  session: TerminalSession | null;
  sessionId: number | null;
  /** 状態から消えた。attachが済んだらすぐ外す */
  dropped: boolean;
}

function terminalIdOf(tab: unknown): string | null {
  const id = (tab as { terminalId?: unknown } | null)?.terminalId;
  return typeof id === "string" ? id : null;
}

function isModelSnapshot(value: unknown): value is ModelSnapshot {
  const v = value as Partial<ModelSnapshot> | null;
  return typeof v?.focusedWindowId === "string" && Array.isArray(v.windows);
}

export function createRemoteAppState(options: RemoteAppStateOptions): AppStates {
  let disposed = false;
  const client: ServerClient = options.connection.client;
  let current: ModelSnapshot = { focusedWindowId: "", windows: [] };
  const revision = signal(0);
  const windows = signal<WindowId[]>([]);
  const focusedWindow = signal<WindowId>("");
  const views = new Map<WindowId, Signal<LayoutView>>();
  const forWindowCache = new Map<WindowId, AppState>();
  const managers = new Map<WindowId, GuiWorkspaceManager>();
  /** 端末の番号ごとの複製 */
  const replicas = new Map<string, Replica>();
  /** 状態に載っているタブの端末の番号 */
  let terminalOfTab = new Map<TabId, string>();

  const stateOf = (windowId: WindowId | undefined): AppRenderState | null =>
    current.windows.find((w) => w.windowId === (windowId ?? current.focusedWindowId))?.state ??
    null;

  function send(windowId: WindowId | undefined, method: string, args: unknown[]): void {
    const params = windowId === undefined ? { method, args } : { window: windowId, method, args };
    client.call("model.call", params).catch((err: unknown) => {
      options.log(`${method}に失敗しました: ${String(err)}`);
    });
  }

  function sessionOfTab(tabId: TabId): TerminalSession | null {
    const terminalId = terminalOfTab.get(tabId);
    return terminalId === undefined ? null : (replicas.get(terminalId)?.session ?? null);
  }

  function isExited(tabId: TabId): boolean {
    return current.windows.some((w) => w.state?.workspace.board?.exitedTabIds.includes(tabId));
  }

  function sessionIdOf(tab: unknown): number | null {
    const terminalId = terminalIdOf(tab);
    return terminalId === null ? null : (replicas.get(terminalId)?.sessionId ?? null);
  }

  function refreshViews(): void {
    batch(() => {
      for (const { windowId, state } of current.windows) {
        const view = views.get(windowId);
        if (view && state) view.set(toView(state, sessionIdOf));
      }
      revision.update((n) => n + 1);
    });
  }

  function attach(terminalId: string, replica: Replica): void {
    client
      .attachTerminal(terminalId, {
        ...PLACEHOLDER_SIZE,
        maxScrollback: options.getMaxScrollback(),
      })
      .then(
        (attached) => {
          if (disposed || replica.dropped) {
            attached.detach();
            return;
          }
          // 出来事（タイトル・ベル・終了など）はサーバーのモデルが持つので、複製からは受けない。
          // OSC 52もサーバーが最後に操作したGUIへ回すので、複製では書かない（映している全部のPCに書かないため）
          replica.session = createReplicaSession(
            attached,
            {},
            {
              writeClipboard: () => {},
              copy: copyToClipboard,
            },
          );
          replica.sessionId = attached.native.id();
          refreshViews();
        },
        (err: unknown) => {
          options.log(`端末${terminalId}の複製を作れませんでした: ${String(err)}`);
          replicas.delete(terminalId);
        },
      );
  }

  /** 状態に載っている端末の複製を作り、消えた端末の複製を外す */
  function syncReplicas(): void {
    const next = new Map<TabId, string>();
    for (const { state } of current.windows) {
      for (const [tabId, tab] of Object.entries(state?.workspace.board?.tabs ?? {})) {
        const terminalId = terminalIdOf(tab);
        if (terminalId !== null) next.set(tabId, terminalId);
      }
    }
    terminalOfTab = next;
    const alive = new Set(next.values());
    for (const [terminalId, replica] of replicas) {
      if (alive.has(terminalId)) continue;
      replica.dropped = true;
      replica.session?.dispose();
      replicas.delete(terminalId);
    }
    for (const terminalId of alive) {
      if (replicas.has(terminalId)) continue;
      const replica: Replica = { session: null, sessionId: null, dropped: false };
      replicas.set(terminalId, replica);
      attach(terminalId, replica);
    }
  }

  /** フォーカスのあるウィンドウで、画面に出ているタブのベルの印を消す */
  function clearVisibleBells(): void {
    for (const { windowId, state } of current.windows) {
      if (!options.isWindowFocused?.(windowId)) continue;
      const board = state?.workspace.board;
      if (!board || board.bellTabIds.length === 0) continue;
      const reader = createModelReader(() => state);
      if (board.bellTabIds.some((tabId) => reader.isTabVisible(tabId))) {
        send(windowId, "clearBellOnVisibleTabs", []);
      }
    }
  }

  /** `clearBells`はfalseにすると見えているタブのベルの印を消さない（作っている最中の1回目。呼び出し元の準備がまだ） */
  function apply(snapshot: ModelSnapshot, clearBells = true): void {
    if (disposed) return;
    current = snapshot;
    const ids = snapshot.windows.map((w) => w.windowId);
    for (const id of ids) {
      if (!views.has(id)) views.set(id, signal<LayoutView>(EMPTY_VIEW, { equals: sameJson }));
    }
    for (const id of views.keys()) {
      if (ids.includes(id)) continue;
      views.delete(id);
      forWindowCache.delete(id);
      managers.delete(id);
    }
    if (!sameJson(windows(), ids)) windows.set(ids);
    focusedWindow.set(snapshot.focusedWindowId);
    syncReplicas();
    refreshViews();
    if (clearBells) clearVisibleBells();
  }

  function writes(windowId: WindowId | undefined): GuiWriteMethods {
    const out: Record<string, (...args: unknown[]) => void> = {};
    for (const method of GUI_WRITE_METHODS) {
      out[method] = (...args) => send(windowId, method, args);
    }
    return out as GuiWriteMethods;
  }

  function terminalMethods(windowId: WindowId | undefined): GuiTerminalMethods {
    const reader = createModelReader(() => stateOf(windowId));
    // コピーモード・スクロールは描画の外の変化なので、ステータスバーなどを評価し直させる
    const touched = () => revision.update((n) => n + 1);
    return {
      handleInput(tabId, data) {
        const session = sessionOfTab(tabId);
        // 終わったタブを閉じる・起動を待つタブへ溜めるのはサーバーのモデルが行う
        if (session === null || isExited(tabId)) send(windowId, "handleInput", [tabId, data]);
        else session.write(data);
      },
      handlePaste(tabId, data) {
        if (isExited(tabId)) return;
        sessionOfTab(tabId)?.paste(data);
      },
      handleMouseEvent(tabId, ev) {
        if (isExited(tabId)) return;
        sessionOfTab(tabId)?.mouseEvent(ev);
      },
      enterCopyMode(tabId, selection) {
        const session = sessionOfTab(tabId);
        if (!session) return;
        session.enterCopyMode(selection);
        touched();
      },
      handleCopyModeKey(tabId, press) {
        if (!sessionOfTab(tabId)?.handleCopyModeKey(press)) return false;
        touched();
        return true;
      },
      handleScroll(tabId, deltaLines) {
        sessionOfTab(tabId)?.scroll(deltaLines);
      },
      handleScrollToTop(tabId) {
        sessionOfTab(tabId)?.scrollToTop();
      },
      handleScrollToBottom(tabId) {
        sessionOfTab(tabId)?.scrollToBottom();
      },
      handleJumpPrompt(tabId, direction) {
        sessionOfTab(tabId)?.jumpPrompt(direction);
      },
      showTab(tabId) {
        if (reader.locateTab(tabId) === null) return false;
        send(windowId, "showTab", [tabId]);
        return true;
      },
    };
  }

  function workspaceManager(windowId: WindowId | undefined): GuiWorkspaceManager {
    const sent = writes(windowId);
    return {
      ...createModelReader(() => stateOf(windowId)),
      ...sent,
      ...terminalMethods(windowId),
      // 複製の桁数・行数はサーバーの正本に従うので、手元で変えるのはセルの寸法だけ
      handleResize(tabId, cols, rows, cellWidthPx, cellHeightPx) {
        sessionOfTab(tabId)?.setCellSize(cellWidthPx, cellHeightPx);
        sent.handleResize(tabId, cols, rows, cellWidthPx, cellHeightPx);
      },
    };
  }

  function managerOf(windowId: WindowId): GuiWorkspaceManager {
    const cached = managers.get(windowId);
    if (cached) return cached;
    const created = workspaceManager(windowId);
    managers.set(windowId, created);
    return created;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const replica of replicas.values()) {
      replica.dropped = true;
      replica.session?.dispose();
    }
    replicas.clear();
    client.close();
  }

  const manager: GuiWindowManager = {
    ...workspaceManager(undefined),
    get mainWindowId() {
      return current.windows[0]?.windowId ?? "";
    },
    listWindows: () => listWindowsOf(current),
    hasWindow: (windowId) => current.windows.some((w) => w.windowId === windowId),
    getFocusedWindowId: () => current.focusedWindowId,
    setFocusedWindow: (windowId) => send(undefined, "setFocusedWindow", [windowId]),
    windowIdOfTab: (tabId) => windowIdOfTab(current, tabId),
    managerOf,
    snapshotOf: (windowId) => stateOf(windowId),
    newWindow: () => send(undefined, "newWindow", []),
    closeWindow: (windowId) => send(undefined, "closeWindow", [windowId]),
    dispose,
  };

  void client.closed.then(() => {
    if (!disposed) options.onDisconnected("サーバーとの接続が切れました");
  });
  apply(options.connection.initial, false);
  // 繋いでから描き始めるまでに届いた変化は、最初の状態の後に当てる
  options.connection.listen((snapshot) => apply(snapshot));

  function forWindow(windowId: WindowId): AppState {
    const cached = forWindowCache.get(windowId);
    if (cached) return cached;
    const state: AppState = {
      manager: managerOf(windowId),
      view: () => views.get(windowId)?.() ?? EMPTY_VIEW,
      refresh: refreshViews,
      revision,
      dispose: () => {},
    };
    forWindowCache.set(windowId, state);
    return state;
  }

  return {
    manager,
    view: () => views.get(focusedWindow())?.() ?? EMPTY_VIEW,
    windows,
    forWindow,
    focusWindow(windowId) {
      send(undefined, "setFocusedWindow", [windowId]);
      clearVisibleBells();
    },
    refresh: refreshViews,
    revision,
    dispose,
  };
}

/** サーバーへ繋ぎ、モデルの変化を受け取り始めたもの */
export interface RemoteModelConnection {
  client: ServerClient;
  /** `model.subscribe`の答え（繋いだ時点の状態） */
  initial: ModelSnapshot;
  /** 以降の`model.changed`を受け取る。それまでに届いたものは最新の1つを渡す */
  listen(onChanged: (snapshot: ModelSnapshot) => void): void;
  /**
   * サーバーから回ってくる呼び出し（`gui.*`）に`handlers`で答え始め、`gui.register`でGUIの機能を頼める
   * クライアントとして名乗る。答えるにはアプリの状態・設定が要るので、繋いだ後で渡す
   */
  serveGui(handlers: Record<string, Handler>): Promise<void>;
  /** サーバーが止まると知らせてきた理由。知らせが無ければnull（切れたならサーバーが落ちた） */
  exiting(): ServerExitingParams | null;
  /** 繋いだときの`server.status`（OS・ホームなど）。聞けなければnull */
  status: ServerStatus | null;
}

/**
 * `socketPath`のサーバーへ繋ぎ、モデルの今の状態を受け取る。メインウィンドウは最初の描画で宣言しないと
 * nshが空のウィンドウを開くので、描き始める前にこれを待つ
 */
export async function connectRemoteModel(
  socketPath: string,
  log: (message: string) => void,
  /** 起動するはずのサーバーの実行ファイルの値。繋いだサーバーと違えば`OutdatedServerError`で失敗する */
  expectedServer: string | null = null,
): Promise<RemoteModelConnection> {
  let latest: ModelSnapshot | null = null;
  let listener: ((snapshot: ModelSnapshot) => void) | null = null;
  let exiting: ServerExitingParams | null = null;
  // 呼び出しのたびに名前で引くので、後から足したものにも答える
  const served: Record<string, Handler> = {};
  const client = await connectServer(socketPath, {
    log,
    handlers: served,
    notify(method, params) {
      if (method === SERVER_EXITING) {
        exiting = serverExitingOf(params);
        return;
      }
      if (method !== "model.changed") return;
      if (!isModelSnapshot(params)) {
        log("model.changedの形が読めません");
        return;
      }
      if (listener) listener(params);
      else latest = params;
    },
  });
  if (isServerOutdated(client.welcome.server, expectedServer)) {
    client.close();
    throw new OutdatedServerError(client.welcome.server);
  }
  log(`${socketPath}のniwaterm-server ${client.welcome.server}へ繋ぎました`);
  const initial = await client.call("model.subscribe");
  if (!isModelSnapshot(initial)) {
    client.close();
    throw new Error("model.subscribeの答えの形が読めません");
  }
  const status = (await client.call(SERVER_STATUS).catch((err: unknown) => {
    log(`server.statusを聞けませんでした: ${String(err)}`);
    return null;
  })) as ServerStatus | null;
  return {
    client,
    initial,
    listen(onChanged) {
      listener = onChanged;
      if (latest) onChanged(latest);
      latest = null;
    },
    async serveGui(handlers) {
      Object.assign(served, handlers);
      await client.call("gui.register");
    },
    exiting: () => exiting,
    status,
  };
}
