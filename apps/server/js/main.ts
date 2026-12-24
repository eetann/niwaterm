// サーバーの内蔵QuickJSで最初に評価するスクリプト（build.rsがbunで1ファイルにまとめる）。
// モデル・端末・設定を組み立て、Rust側が出来事を伝える`__niwaServer`を置く

import { timers } from "./globals";

import type { NiwaNotifyOptions, NiwatermConfig } from "@niwaterm/config";
import {
  APPLY_STARTUP_LAYOUT,
  applyAndBindStartupLayout,
  applyAndBindStartupLayoutInputOf,
  applyStartupLayouts,
} from "../../../packages/core/board-startup";
import { listHoverButtons } from "../../../packages/core/hover-buttons";
import { createTextRememberedValuesStore } from "../../../packages/core/command-templates";
import { createServerConfig } from "../../../packages/core/config-remote";
import { GUI_METHODS } from "../../../packages/core/gui-features";
import { GUI_NIWA_METHODS, remoteGuiNiwa } from "../../../packages/core/gui-niwa";
import { createShellRunner, detectShellProfiles } from "../../../packages/core/process-run";
import { createLayoutSource, type ProjectConfigHost } from "../../../packages/core/project-config";
import { watchUserConfig } from "../../../packages/core/user-config";
import type { Notify } from "../../../packages/protocol/src/control";
import {
  SERVER_EXITING,
  SERVER_SHUTDOWN,
  SERVER_STATUS,
  type ServerExitingParams,
  type ServerStatus,
} from "../../../packages/protocol/src/lifecycle";
import {
  remoteOpenParamsOf,
  SERVER_REMOTE_CLOSE,
  SERVER_REMOTE_OPEN,
  SERVER_REMOTE_SHOW,
} from "../../../packages/protocol/src/remote";
import {
  autostartSetParamsOf,
  SERVER_AUTOSTART_SET,
  SERVER_AUTOSTART_SHOW,
} from "../../../packages/protocol/src/autostart";
import { createArbiter, RESIZE_METHOD } from "./arbiter";
import { loadServerConfig, openConfigVm } from "./config";
import { createGuiClients } from "./gui";
import { createGuestConfigs, routeConfigHandlers } from "./guest-config";
import { CONFIG_GUEST_LOAD, guestConfigPayloadOf } from "../../../packages/core/guest-config";
import { createServerConfig as createConfigFunctions } from "../../../packages/core/config-remote";
import { createServerIpc } from "./ipc";
import { localOnly } from "./local-only";
import { createServerModel } from "./model";
import { createServerNiwa } from "./niwa";
import { createProcesses } from "./processes";
import { createRemoteControl } from "./remote";
import { createRpc, type Handler } from "../../../packages/protocol/src/rpc";
import { createServerSessions } from "./session";
import { createTerminals } from "./terminals";

/** コマンドテンプレートの前回入力値の保存先（状態ディレクトリ） */
const REMEMBERED_VALUES_FILE = "command-template-values.json";

/**
 * 起動時レイアウトを組む前に、設定の読み込みとシェルの検出を待つ上限。設定の関数がGUIの機能を待つ・
 * WSLが起動に手間取るなどで終わらなくても、クライアントが描き始められるようにする
 */
const STARTUP_WAIT_MS = 5000;

const options = JSON.parse(__host.options) as ServerOptions;
const terminals = createTerminals(__host);
const processes = createProcesses(__host);
const tailnet = createRemoteControl(__host);
const runShell = createShellRunner(processes.run, options.platform);

const projectConfigHost: ProjectConfigHost = {
  platform: options.platform,
  dirExists: (path) => __host.dirExists(path),
  fileExists: (path) => __host.fileExists(path),
  packageEntry: options.packageEntry,
  openConfigVm: (entry, packageEntry) => openConfigVm(__host, entry, packageEntry),
  runShell,
  log: __host.log,
};

/** モデルの変化を知らせる接続（`model.subscribe`した接続） */
const subscribers = new Set<number>();

/** 繋いでいる接続と、helloで名乗ったクライアントの名前 */
const clients = new Map<number, string>();
/** ホストPCの外から繋いできた接続 */
const remotes = new Set<number>();
const isRemote = (conn: number) => remotes.has(conn);
const startedAt = Date.now();

const model = createServerModel({
  createSession: createServerSessions(__host, terminals, options.platform, (text) => {
    // 同じタブを映しているGUIが何台あっても、書くのは最後に操作したPCのクリップボードだけ
    gui.call(GUI_NIWA_METHODS.clipboardWrite, { text }).catch((err: unknown) => {
      __host.log("error", `[clipboard] ${String(err)}`);
    });
  }),
  platform: options.platform,
  stateFiles:
    options.stateDir === null
      ? null
      : {
          read: (name) => __host.readStateFile(name) ?? null,
          write: (name, text) => __host.writeStateFile(name, text),
        },
  dirExists: (path) => __host.dirExists(path),
  popupCaptureFiles: {
    pathFor: (tabId) => {
      const sep = options.platform === "win32" ? "\\" : "/";
      return `${__host.tempDir().replace(/[\\/]+$/u, "")}${sep}niwaterm-popup-capture-${tabId}.out`;
    },
    // コマンドが始まる前に閉じた場合はファイルが無く、null
    take: (path) => {
      const bytes = __host.takeFile(path);
      return bytes === null ? null : new Uint8Array(bytes);
    },
  },
  log: __host.log,
  onChanged() {
    broadcast("model.changed", model.snapshot());
  },
  // 最後のタブを閉じたら終わる
  onAllClosed: () => exitServer("allClosed"),
  onBell: (tabId) => void niwa.bell(tabId),
});

function broadcast(method: string, params: unknown): void {
  if (subscribers.size === 0) return;
  const message: Notify = { type: "notify", method, params };
  const text = JSON.stringify(message);
  for (const conn of subscribers) __host.send(conn, text);
}

/**
 * 繋いでいるクライアントへ終わることを知らせてから止める。知らせが無いまま切れたら、
 * クライアントはサーバーが落ちたものとして扱う
 */
function exitServer(reason: ServerExitingParams["reason"]): void {
  broadcast(SERVER_EXITING, { reason } satisfies ServerExitingParams);
  __host.exit();
}

// 端末の大きさとGUIの機能の頼み先を、最後に操作したクライアントに合わせる
const arbiter = createArbiter<unknown>((call) => model.call(call));
const gui = createGuiClients(
  (conn, method, params) => rpc.call(conn, method, params),
  () => arbiter.active(),
);
const guiNiwa = remoteGuiNiwa(gui.call, (message) => __host.log("error", `[config] ${message}`));

const niwa = createServerNiwa({
  platform: options.platform,
  configEntry: options.config,
  manager: model.manager,
  runShell,
  gui: guiNiwa,
  fileExists: (path) => __host.fileExists(path),
  rememberedValues:
    options.stateDir === null
      ? undefined
      : createTextRememberedValuesStore({
          read: () => __host.readStateFile(REMEMBERED_VALUES_FILE) ?? null,
          write: (text) => __host.writeStateFile(REMEMBERED_VALUES_FILE, text),
          log: (message) => __host.log("error", `[commandTemplates] ${message}`),
        }),
  reload: () => config.reload(),
  log: __host.log,
});

// 設定の関数（キー割り当て・ホバーボタン・ステータスバー等）を、GUIから頼まれてこのサーバーの設定VMで動かす
const serverConfig = createServerConfig({
  resolved: () => niwa.resolved(),
  gui: gui.call,
  log: (message) => __host.log("error", `[config] ${message}`),
});

const config = loadServerConfig(
  __host,
  {
    entry: options.config,
    packageEntry: options.packageEntry,
    log: __host.log,
    niwa: niwa.vmHost,
    onLoad(loaded) {
      model.setConfig(niwa.apply(loaded as NiwatermConfig | null));
      serverConfig.rebuild();
    },
  },
  watchUserConfig,
);

// 接続先を見ているGUIが送ってきた手元の設定を、その接続専用の設定VMで動かす（guest-config.ts）
const guests = createGuestConfigs({
  write: (conn, payload) =>
    __host.writeGuestConfig(conn, payload.entry, JSON.stringify(payload.files)),
  remove: (conn) => __host.removeGuestConfig(conn),
  createNiwa: (conn, entry, reload) => {
    const call = (method: string, params: unknown) => rpc.call(conn, method, params);
    return createServerNiwa({
      platform: options.platform,
      configEntry: entry,
      manager: model.manager,
      runShell,
      gui: remoteGuiNiwa(call, (message) => __host.log("error", `[guest config] ${message}`)),
      fileExists: (path) => __host.fileExists(path),
      reload,
      log: __host.log,
    });
  },
  createFunctions: (conn, guestNiwa) =>
    createConfigFunctions({
      resolved: () => guestNiwa.resolved(),
      gui: (method, params) => rpc.call(conn, method, params),
      log: (message) => __host.log("error", `[guest config] ${message}`),
    }),
  load: (entry, guestNiwa, onLoad) =>
    loadServerConfig(
      __host,
      {
        entry,
        packageEntry: options.packageEntry,
        log: __host.log,
        niwa: guestNiwa.vmHost,
        onLoad(loaded) {
          // ゲストの設定はこのサーバーのモデルの設定（シェル・レイアウトなど）には使わない
          guestNiwa.apply(loaded as NiwatermConfig | null);
          onLoad();
        },
      },
      watchUserConfig,
    ),
});

// Windowsで見つけたPowerShell・WSLのディストロを、設定のshell.profilesと合わせて並べる
const shellsDetected: Promise<void> =
  options.platform === "win32"
    ? detectShellProfiles(processes.run, (message) => __host.log("log", message)).then(
        (profiles) => {
          model.setConfig(niwa.setDetectedShellProfiles(profiles));
          serverConfig.rebuild();
        },
      )
    : Promise.resolve();

const ipc = createServerIpc({
  appVariant: options.appVariant,
  pid: options.pid,
  manager: model.manager,
  gui: gui.call,
  getShellProfiles: () => niwa.resolved().shellProfiles,
  getLayoutSource: () => createLayoutSource(niwa.resolved().layouts, projectConfigHost),
  listHoverButtons: (tabId) => listHoverButtons(niwa.resolved(), model.manager, tabId),
});

/** GUIが名乗る前に起きた、利用者へ知らせること。名乗ったGUIへまとめて送る */
const pendingNotices: NiwaNotifyOptions[] = [];

function notice(n: NiwaNotifyOptions): void {
  __host.log("error", `[layout] ${n.title}: ${n.body ?? ""}`);
  pendingNotices.push(n);
}

function flushNotices(): void {
  for (const n of pendingNotices.splice(0)) {
    gui.call(GUI_METHODS.notify, n).catch((err: unknown) => {
      __host.log("error", `[layout] 知らせを送れませんでした: ${String(err)}`);
    });
  }
}

/**
 * 起動時レイアウト（restoreMode: "layout"）のBoardを、設定を読み、シェルを見つけてからプリセットで組み直す
 * （プリセットのタブはWSLのディストロのプロファイルを指せる）。済むまで`model.subscribe`に答えない。
 * 先に描かれるとタブの大きさが届いてPTYが起動し、プリセットの組み直しで閉じられてcommandを取りこぼすため。
 * 描き始めてから設定を解き直すと、ステータスバーなどの部品をもう一度評価することにもなる
 */
const startup: Promise<void> = Promise.race([
  Promise.all([config.settled, shellsDetected.catch(() => {})]),
  new Promise<void>((resolve) => setTimeout(resolve, STARTUP_WAIT_MS)),
])
  .then(() => {
    const resolved = niwa.resolved();
    return applyStartupLayouts(
      model.manager,
      resolved.shellProfiles,
      createLayoutSource(resolved.layouts, projectConfigHost),
      resolved.resume.allow,
      notice,
    );
  })
  .catch((err: unknown) => {
    notice({ title: "起動時レイアウトを適用できませんでした", body: String(err) });
  });

const handlers: Record<string, Handler> = {
  ping: () => ({ pong: true }),
  ...terminals.handlers,
  ...gui.handlers,
  ...ipc.handlers,
  ...guiNiwa.handlers,
  ...routeConfigHandlers(serverConfig.handlers, guests),
  [CONFIG_GUEST_LOAD]: (params, { conn }) => {
    const payload = guestConfigPayloadOf(params);
    if (payload === null) throw new Error("expected { entry, files } inside the config directory");
    return guests.load(conn, payload);
  },
  "gui.register": (params, ctx) => {
    const result = gui.handlers["gui.register"]!(params, ctx);
    flushNotices();
    return result;
  },
  "config.status": () => config.status(),
  "model.snapshot": () => model.snapshot(),
  "model.call": (params, { conn }) => {
    const { method, args } = (params ?? {}) as { method?: unknown; args?: unknown };
    if (method === RESIZE_METHOD && Array.isArray(args) && typeof args[0] === "string") {
      arbiter.resize(conn, args[0], params);
      return null;
    }
    arbiter.touch(conn);
    return model.call(params);
  },
  // 以降の変化を`model.changed`で受け取る。今の状態を返す
  "model.subscribe": async (_params, { conn }) => {
    await startup;
    subscribers.add(conn);
    return model.snapshot();
  },
  // サイドバーのメニューから選んだプリセットを、今すぐ適用して起動時レイアウトにも紐づける
  [APPLY_STARTUP_LAYOUT]: (params) => {
    const input = applyAndBindStartupLayoutInputOf(params);
    if (input === null) throw new Error("expected { boardId, preset, cwd?, trust? }");
    const resolved = niwa.resolved();
    return applyAndBindStartupLayout(
      model.manager,
      resolved.shellProfiles,
      createLayoutSource(resolved.layouts, projectConfigHost),
      input,
    );
  },
  [SERVER_STATUS]: (): ServerStatus => ({
    pid: options.pid,
    appVariant: options.appVariant,
    version: options.version,
    socket: options.socket,
    stateDir: options.stateDir,
    startedAt,
    clients: [...clients].map(([conn, client]) => ({ client, gui: gui.isRegistered(conn) })),
    terminals: terminals.count(),
    platform: options.platform,
    homeDir: options.homeDir,
  }),
  // 答えを返してから、状態を保存して止まる
  [SERVER_SHUTDOWN]: localOnly(
    SERVER_SHUTDOWN,
    () => {
      setTimeout(() => {
        model.flush();
        exitServer("shutdown");
      }, 0);
      return null;
    },
    isRemote,
  ),
  // 閉じると外からは開き直せず、開くかどうかもホストPCの前で決めることなので、ホストPCの中からだけ許す
  [SERVER_REMOTE_OPEN]: localOnly(
    SERVER_REMOTE_OPEN,
    (params) => {
      const open = remoteOpenParamsOf(params);
      if (open === null) throw new Error("expected { port?: 1-65535 }");
      return tailnet.request({ op: "open", ...open });
    },
    isRemote,
  ),
  [SERVER_REMOTE_CLOSE]: localOnly(
    SERVER_REMOTE_CLOSE,
    () => tailnet.request({ op: "close" }),
    isRemote,
  ),
  [SERVER_REMOTE_SHOW]: () => tailnet.request({ op: "show" }),
  [SERVER_AUTOSTART_SHOW]: () => JSON.parse(__host.autostartShow()),
  // ホストPCのログインの設定を書き換えるので、ホストPCの中からだけ許す
  [SERVER_AUTOSTART_SET]: localOnly(
    SERVER_AUTOSTART_SET,
    (params) => {
      const set = autostartSetParamsOf(params);
      if (set === null) throw new Error("expected { enabled: boolean }");
      return JSON.parse(__host.autostartSet(set.enabled));
    },
    isRemote,
  ),
  "model.unsubscribe": (_params, { conn }) => {
    subscribers.delete(conn);
    return null;
  },
};

const rpc = createRpc({
  handlers,
  send: (conn, message) => __host.send(conn, JSON.stringify(message)),
  log: (message) => __host.log("error", message),
});

globalThis.__niwaServer = {
  connected(conn, client, remote) {
    clients.set(conn, client);
    if (remote) remotes.add(conn);
  },
  message: rpc.message,
  typed(conn) {
    arbiter.touch(conn);
  },
  disconnected(conn) {
    clients.delete(conn);
    remotes.delete(conn);
    arbiter.disconnected(conn);
    subscribers.delete(conn);
    gui.disconnected(conn);
    guests.drop(conn);
    rpc.disconnected(conn);
  },
  timer: timers.fire,
  terminal: terminals.event,
  process: processes.done,
  remote: tailnet.done,
};
