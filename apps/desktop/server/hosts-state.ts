// GUIが繋ぐサーバー（自分のPCと接続先のホスト）を束ねる。ホストごとに接続を保ち（切れたら繋ぎ直す）、
// 繋がるたびにそのサーバーのモデルを描くアプリの状態を作る。画面に出すのは1つのホスト（表示中のホスト）で、
// キー割り当て・ステータスバーなどは表示中のホストのアプリの状態を代理（`displayed`）越しに触る。
//
// 切れたホストのアプリの状態は、繋ぎ直せるまで捨てない。最後に見えていた画面を残したまま幕をかけるため

import { batch, signal, type Signal, untracked } from "nsh";
import {
  createHostLink,
  type HostLink,
  type HostLinkState,
} from "../../../packages/core/host-link";
import {
  addHost,
  HOSTS_FILE,
  parseHostsFile,
  type RemoteHost,
  removeHost,
  renameHost,
  serializeHosts,
  setHostConnected,
} from "../../../packages/core/remote-hosts";
import type { Handler } from "../../../packages/protocol/src/rpc";
import type { AppStates } from "../layout/app-state";
import type { GuiWindowManager } from "../layout/gui-manager";
import type { RemoteModelConnection } from "./remote-app-state";

/** 自分のPCのホストのid */
export const LOCAL_HOST_ID = "local";

/** 繋いだホスト1台ぶん */
export interface HostSession {
  remote: RemoteModelConnection;
  app: AppStates;
}

export type HostStatus = HostLinkState<HostSession>["kind"];

export interface HostEntry {
  id: string;
  name: string;
  /** 接続先のアドレス。自分のPCはnull */
  address: string | null;
  status: HostStatus;
  /** 繋ぎ直すまで待っているときの、何回目か・理由 */
  attempt: number;
  error: string | null;
  /** 一度でも繋がったか（「繋いでいます」と「再接続しています」を分ける） */
  everConnected: boolean;
}

export interface HostsStateOptions {
  /** 自分のPCのサーバーへ繋ぐ（いなければ起動する）。最初の1本は描き始める前に繋いだものを渡す */
  local: { initial: RemoteModelConnection; reconnect(): Promise<RemoteModelConnection> };
  /** 接続先のサーバーへ繋ぐ */
  connectRemote(address: string): Promise<RemoteModelConnection>;
  /** 繋いだサーバーのモデルを描くアプリの状態を作る */
  createApp(hostId: string, remote: RemoteModelConnection): AppStates;
  /** 自分のPCのサーバーが止まると知らせてから切れた（`niwa server stop`など）。GUIも終わる */
  onLocalServerExited(reason: string): void;
  readHosts(): string | null;
  writeHosts(text: string): void;
  log(message: string): void;
}

export interface HostsState {
  /** タブに並べるホスト。先頭が自分のPC */
  entries: () => HostEntry[];
  /** 繋いでいない保存済みの接続先 */
  saved: () => RemoteHost[];
  displayedId: () => string;
  /** 表示中のホストを切り替える。繋いでいないホストは選べない */
  display(hostId: string): void;
  /** 表示中のホストのアプリの状態。繋いだことがなければnull（自分のPCは必ずある） */
  sessionOf(hostId: string): HostSession | null;
  /** 自分のPCのアプリの状態（OSのウィンドウはこれに従って開く） */
  local: () => AppStates;
  /** 表示中のホストのアプリの状態の代理。中身は切り替えに追従する */
  displayed: AppStates;
  /** 表示中のホストの、繋ぎ直すたびに増える番号。描画をホスト・接続ごとに作り直すのに使う */
  displayedKey: () => string;
  /** `hostId`の、繋ぎ直すたびに変わる値 */
  keyOf(hostId: string): string;
  /** 表示中のホストの状態 */
  displayedEntry: () => HostEntry;
  /** 表示中のホストが自分のPCか */
  isLocalDisplayed: () => boolean;
  /** 表示中のホストのサーバーへの呼び出し */
  callDisplayed(method: string, params?: unknown): Promise<unknown>;
  /** 接続先を足して繋ぎ、表示を切り替える。アドレスの形が違えば理由を返す */
  connect(address: string, name?: string): string | null;
  /** 保存済みの接続先へ繋ぎ、表示を切り替える */
  connectSaved(hostId: string): void;
  retryNow(hostId: string): void;
  /** 切断してタブを閉じる（接続先の一覧には残す） */
  disconnect(hostId: string): void;
  rename(hostId: string, name: string): void;
  /** 接続先の一覧から消す */
  remove(hostId: string): void;
  /** サーバーから回ってくるGUIの機能の呼び出しに答え始める。以降に繋いだホストにも名乗る */
  serveGui(handlersOf: (hostId: string, session: HostSession) => Record<string, Handler>): void;
  dispose(): void;
}

interface Slot {
  id: string;
  link: HostLink<HostSession> | null;
  state: Signal<HostLinkState<HostSession>>;
  /** 最後に繋がったときのもの。切れても繋ぎ直せるまで残す */
  session: Signal<HostSession | null>;
  generation: Signal<number>;
}

export function createHostsState(options: HostsStateOptions): HostsState {
  let disposed = false;
  let guiHandlersOf: ((hostId: string, session: HostSession) => Record<string, Handler>) | null =
    null;
  const hosts = signal<RemoteHost[]>(parseHostsFile(options.readHosts()));
  const slots = signal<Slot[]>([]);
  const displayedId = signal(LOCAL_HOST_ID);

  function save(next: RemoteHost[]): void {
    hosts.set(next);
    try {
      options.writeHosts(serializeHosts(next));
    } catch (err) {
      options.log(`${HOSTS_FILE}を書けませんでした: ${String(err)}`);
    }
  }

  const slotOf = (id: string) => untracked(slots).find((s) => s.id === id) ?? null;

  function serve(slot: Slot, session: HostSession): void {
    if (!guiHandlersOf) return;
    session.remote.serveGui(guiHandlersOf(slot.id, session)).catch((err: unknown) => {
      // 名乗れなくても描画と入力は使える。CLIのフォント・通知などGUIの機能だけが使えない
      options.log(`${slot.id}: GUIとして名乗れませんでした: ${String(err)}`);
    });
  }

  function adopt(slot: Slot, remote: RemoteModelConnection): HostSession {
    const session = { remote, app: options.createApp(slot.id, remote) };
    const previous = untracked(slot.session);
    batch(() => {
      slot.session.set(session);
      slot.generation.update((n) => n + 1);
    });
    previous?.app.dispose();
    serve(slot, session);
    return session;
  }

  function startLink(slot: Slot, connect: () => Promise<HostSession>): void {
    slot.link = createHostLink<HostSession>({
      connect,
      dropped: async (session) => {
        await session.remote.client.closed;
        const exiting = session.remote.exiting();
        if (exiting !== null) {
          if (slot.id === LOCAL_HOST_ID) options.onLocalServerExited(exiting.reason);
          return `サーバーが止まりました（${exiting.reason}）`;
        }
        return "サーバーとの接続が切れました";
      },
      // 描いている画面は繋ぎ直せるまで残すので、ここでは接続だけを閉じる
      release: (session) => session.remote.client.close(),
      onChange: (state) => {
        if (disposed) return;
        slot.state.set(state);
        if (state.kind === "waiting") options.log(`${slot.id}: ${state.error}`);
      },
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
      now: () => Date.now(),
    });
  }

  function newSlot(id: string): Slot {
    return {
      id,
      link: null,
      state: signal<HostLinkState<HostSession>>({
        kind: "connecting",
        attempt: 1,
        everConnected: false,
      }),
      session: signal<HostSession | null>(null),
      generation: signal(0),
    };
  }

  // 自分のPCは描き始める前に繋いだ1本から始め、切れたら起動し直しも含めて繋ぎ直す。最初の1本のアプリの状態は
  // すぐに作る。作った直後に描き始めるため
  const localSlot = newSlot(LOCAL_HOST_ID);
  {
    let first: HostSession | null = adopt(localSlot, options.local.initial);
    startLink(localSlot, async () => {
      const initial = first;
      first = null;
      return initial ?? adopt(localSlot, await options.local.reconnect());
    });
  }
  slots.set([localSlot]);

  function openRemote(host: RemoteHost): void {
    if (slotOf(host.id)) return;
    const slot = newSlot(host.id);
    slots.update((list) => [...list, slot]);
    startLink(slot, async () => adopt(slot, await options.connectRemote(host.address)));
  }

  function closeSlot(id: string): void {
    const slot = slotOf(id);
    if (!slot || id === LOCAL_HOST_ID) return;
    slot.link?.close();
    if (untracked(displayedId) === id) displayedId.set(LOCAL_HOST_ID);
    slots.update((list) => list.filter((s) => s !== slot));
    untracked(slot.session)?.app.dispose();
  }

  // 閉じたときに繋いでいたホストは、裏で繋ぎ直す（表示は自分のPCから始める）
  for (const host of untracked(hosts)) if (host.connected) openRemote(host);

  const sessionOf = (id: string) =>
    slots()
      .find((s) => s.id === id)
      ?.session() ?? null;
  const localApp = (): AppStates => {
    const session = localSlot.session();
    if (!session) throw new Error("the local server has never been connected");
    return session.app;
  };
  const current = (): AppStates => sessionOf(displayedId())?.app ?? localApp();

  // 中身を呼ばれた時点の表示中のホストへ回す。描画の部品は`app.manager.…`をその都度引くので追従する
  const manager = new Proxy({} as GuiWindowManager, {
    get: (_target, key) => {
      const target = current().manager as unknown as Record<string | symbol, unknown>;
      const value = target[key];
      return typeof value === "function" ? (value as () => unknown).bind(target) : value;
    },
  });
  const displayed: AppStates = {
    get manager() {
      return manager;
    },
    view: () => current().view(),
    windows: () => current().windows(),
    forWindow: (windowId) => current().forWindow(windowId),
    focusWindow: (windowId) => current().focusWindow(windowId),
    refresh: () => current().refresh(),
    revision: () => current().revision(),
    dispose: () => {},
  };

  function keyOf(hostId: string): string {
    const slot = slots().find((s) => s.id === hostId);
    return `${hostId}:${slot?.generation() ?? 0}`;
  }

  function entryOf(slot: Slot): HostEntry {
    const state = slot.state();
    const host = hosts().find((h) => h.id === slot.id);
    return {
      id: slot.id,
      name: slot.id === LOCAL_HOST_ID ? "このPC" : (host?.name ?? slot.id),
      address: host?.address ?? null,
      status: state.kind,
      attempt: state.kind === "waiting" || state.kind === "connecting" ? state.attempt : 0,
      error: state.kind === "waiting" ? state.error : null,
      everConnected:
        state.kind === "connected" || ("everConnected" in state && state.everConnected),
    };
  }

  return {
    entries: () => slots().map(entryOf),
    saved: () => {
      const open = new Set(slots().map((s) => s.id));
      return hosts().filter((h) => !open.has(h.id));
    },
    displayedId,
    display(hostId) {
      if (!slotOf(hostId)) return;
      displayedId.set(hostId);
    },
    sessionOf,
    local: localApp,
    displayed,
    displayedKey: () => keyOf(displayedId()),
    keyOf,
    displayedEntry: () => {
      const id = displayedId();
      return entryOf(slots().find((s) => s.id === id) ?? localSlot);
    },
    isLocalDisplayed: () => displayedId() === LOCAL_HOST_ID,
    callDisplayed: (method, params) => {
      const session = sessionOf(untracked(displayedId)) ?? untracked(localSlot.session);
      if (!session) return Promise.reject(new Error("サーバーへ繋がっていません"));
      return session.remote.client.call(method, params);
    },
    connect(address, name) {
      const result = addHost(untracked(hosts), address, name);
      if (!result.ok) return result.error;
      save(result.hosts);
      openRemote(result.host);
      displayedId.set(result.host.id);
      return null;
    },
    connectSaved(hostId) {
      const host = untracked(hosts).find((h) => h.id === hostId);
      if (!host) return;
      save(setHostConnected(untracked(hosts), hostId, true));
      openRemote(host);
      displayedId.set(hostId);
    },
    retryNow(hostId) {
      slotOf(hostId)?.link?.retryNow();
    },
    disconnect(hostId) {
      if (hostId === LOCAL_HOST_ID) return;
      save(setHostConnected(untracked(hosts), hostId, false));
      closeSlot(hostId);
    },
    rename(hostId, name) {
      save(renameHost(untracked(hosts), hostId, name));
    },
    remove(hostId) {
      if (hostId === LOCAL_HOST_ID) return;
      closeSlot(hostId);
      save(removeHost(untracked(hosts), hostId));
    },
    serveGui(handlersOf) {
      guiHandlersOf = handlersOf;
      for (const slot of untracked(slots)) {
        const session = untracked(slot.session);
        // 接続の状態（slot.state）では絞らない。最初の1本はアプリの状態を先に作り、状態がconnectedになるのは
        // 後のマイクロタスクなので、絞ると名乗る機会を失い、サーバーがGUIの機能を頼めないままになる
        if (session) serve(slot, session);
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const slot of untracked(slots)) {
        slot.link?.close();
        untracked(slot.session)?.app.dispose();
      }
    },
  };
}
