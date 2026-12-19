// サーバーの内蔵QuickJSで最初に評価するスクリプト（build.rsがbunで1ファイルにまとめる）。
// モデル・端末・設定を組み立て、Rust側が出来事を伝える`__niwaServer`を置く

import { timers } from "./globals";

import type { NiwatermConfig } from "@niwaterm/config";
import { listHoverButtons } from "../../../packages/core/hover-buttons";
import { createTextRememberedValuesStore } from "../../../packages/core/command-templates";
import { createServerConfig } from "../../../packages/core/config-remote";
import { remoteGuiNiwa } from "../../../packages/core/gui-niwa";
import { createShellRunner, detectShellProfiles } from "../../../packages/core/process-run";
import { createLayoutSource, type ProjectConfigHost } from "../../../packages/core/project-config";
import { watchUserConfig } from "../../../packages/core/user-config";
import type { Notify } from "../../../packages/protocol/src/control";
import { loadServerConfig, openConfigVm } from "./config";
import { createGuiClients } from "./gui";
import { createServerIpc } from "./ipc";
import { createServerModel } from "./model";
import { createServerNiwa } from "./niwa";
import { createProcesses } from "./processes";
import { createRpc, type Handler } from "../../../packages/protocol/src/rpc";
import { createServerSessions } from "./session";
import { createTerminals } from "./terminals";

/** コマンドテンプレートの前回入力値の保存先（状態ディレクトリ。GUIだけのときと同じ名前） */
const REMEMBERED_VALUES_FILE = "command-template-values.json";

const options = JSON.parse(__host.options) as ServerOptions;
const terminals = createTerminals(__host);
const processes = createProcesses(__host);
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

const model = createServerModel({
  createSession: createServerSessions(__host, terminals, options.platform),
  platform: options.platform,
  stateFiles:
    options.stateDir === null
      ? null
      : {
          read: (name) => __host.readStateFile(name) ?? null,
          write: (name, text) => __host.writeStateFile(name, text),
        },
  dirExists: (path) => __host.dirExists(path),
  log: __host.log,
  onChanged() {
    if (subscribers.size === 0) return;
    const message: Notify = { type: "notify", method: "model.changed", params: model.snapshot() };
    const text = JSON.stringify(message);
    for (const conn of subscribers) __host.send(conn, text);
  },
  // GUIだけのときと同じく、最後のタブを閉じたら終わる（常駐の仕方はサーバーの起動・停止の作りで決める）
  onAllClosed: () => __host.exit(),
  onBell: (tabId) => void niwa.bell(tabId),
});

const gui = createGuiClients((conn, method, params) => rpc.call(conn, method, params));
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

// Windowsで見つけたPowerShell・WSLのディストロを、設定のshell.profilesと合わせて並べる
if (options.platform === "win32") {
  void detectShellProfiles(processes.run, (message) => __host.log("log", message)).then(
    (profiles) => {
      model.setConfig(niwa.setDetectedShellProfiles(profiles));
      serverConfig.rebuild();
    },
  );
}

const ipc = createServerIpc({
  appVariant: options.appVariant,
  pid: options.pid,
  manager: model.manager,
  gui: gui.call,
  getShellProfiles: () => niwa.resolved().shellProfiles,
  getLayoutSource: () => createLayoutSource(niwa.resolved().layouts, projectConfigHost),
  listHoverButtons: (tabId) => listHoverButtons(niwa.resolved(), model.manager, tabId),
});

const handlers: Record<string, Handler> = {
  ping: () => ({ pong: true }),
  ...terminals.handlers,
  ...gui.handlers,
  ...ipc.handlers,
  ...guiNiwa.handlers,
  ...serverConfig.handlers,
  "config.status": () => config.status(),
  "model.snapshot": () => model.snapshot(),
  "model.call": (params) => model.call(params),
  // 以降の変化を`model.changed`で受け取る。今の状態を返す
  "model.subscribe": (_params, { conn }) => {
    subscribers.add(conn);
    return model.snapshot();
  },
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
  connected() {},
  message: rpc.message,
  disconnected(conn) {
    subscribers.delete(conn);
    gui.disconnected(conn);
    rpc.disconnected(conn);
  },
  timer: timers.fire,
  terminal: terminals.event,
  process: processes.done,
};
