// CLI(niwa ping等)からの接続を受け付けるunix socket IPCサーバー。リクエストの処理はcore/ipc-handler.tsが持つ。
// Electrobunのアプリコードは他のネイティブモジュール同様Bun Worker内で動くため、
// Bun.serveのunixオプションがWorker内でも動作することはsmoke testで実機確認済み。

import { unlinkSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import type {
  HoverButtonPosition,
  KeybindingsConfig,
  LayoutsConfig,
  NiwaNotifyOptions,
  ResolvedCustomViewConfig,
  ShellProfile,
} from "@niwaterm/config";
import type { BrowserBridge } from "../core/browser-bridge";
import type { ConfigSummary } from "../core/config-summary";
import {
  createIpcHandler,
  type HoverButtonListEntry,
  type IpcHandler,
  type StatusBarOps,
} from "../core/ipc-handler";
import type { TabId } from "../core/tile-layout";
import type { WindowId, WindowOps } from "../core/window-manager";
import type { WorkspaceManager } from "../core/workspace-manager";
import { appSupportDir } from "./app-paths";
import { APP_VARIANT } from "./app-variant.generated";
import { captureUrlScreenshot, type ScreenshotResult } from "./browser-screenshot";
import { createLayoutSource } from "./project-config";

type CaptureScreenshot = (url: string) => Promise<ScreenshotResult>;

const UNAVAILABLE_BROWSER_BRIDGE: BrowserBridge = {
  navigate: async () => ({ ok: false, error: "browser bridge not available" }),
  getText: async () => ({ ok: false, error: "browser bridge not available" }),
  getHtml: async () => ({ ok: false, error: "browser bridge not available" }),
  getUrl: async () => ({ ok: false, error: "browser bridge not available" }),
};

const UNAVAILABLE_STATUS_BAR: StatusBarOps = {
  refresh: () => ({ ok: false, error: "status bar is not available" }),
  toggle: () => ({ ok: false, error: "status bar is not available" }),
};

/** ウィンドウが1つしか無い前提の既定実装（テスト・単体利用向け） */
function singleWindowOps(workspaceManager: WorkspaceManager): WindowOps {
  return {
    newWindow: () => null,
    closeWindow: () => false,
    listWindows: () => [],
    windowIdOfTab: () => null,
    managerOf: () => workspaceManager,
  };
}

export function ipcSocketPath(): string {
  return join(appSupportDir(), "niwaterm.sock");
}

/**
 * WSL(NixOS等)からniwatermアプリ本体へ接続するためのTCPブリッジ。
 * WSLディストロ内からはWindows側のUnix domain socketへ接続できない
 * （9p/drvfs越しにソケットファイルとして扱えず、Linux側から見るとただの空の
 * regular fileになるため。実機検証済み）ため、Windows限定でTCPも追加でlistenする。
 *
 * ポート番号は固定せずOSに割り当てさせる。固定ポートは他アプリと衝突しうるうえ、
 * WSL2のミラーモードではWSL側のエフェメラルポート範囲と重なるとbindすらできず、
 * しかもその予約はnetstatにもnetshにも現れない
 * （docs/known-issues/wsl-mirrored-mode-breaks-tcp-bridge.md参照）。
 * 割り当てられた実ポートはbridgePortFilePath()のファイルへ書き出し、CLIはそれを読む。
 */
let wslBridgePort: number | null = null;

/**
 * 実際にlistenしているWSLブリッジのポート。listenするまで、およびブリッジを立てない
 * プラットフォーム（macOS等）ではnull。
 * PTY起動時のNIWATERM_BRIDGE_PORT注入（board.ts・config.ts・popup.ts）で使う
 */
export function getWslBridgePort(): number | null {
  return wslBridgePort;
}

/**
 * ブリッジの実ポートを書き出すファイル。Unix domain socketと同じディレクトリに置く。
 * WSLからはソケットそのものは使えない（DrvFsがソケットを表現できない）が、
 * ただのregular fileなら/mnt/c越しに読めるため、CLIはこれで接続先ポートを知る
 * （packages/cli/src/ipc-client.tsのreadBridgePortFile参照）
 */
function bridgePortFilePath(socketPath: string): string {
  return join(dirname(socketPath), "bridge-port");
}

/**
 * TCPブリッジをlistenするアドレスを返す。WSL2のネットワークモードによってWSL側から
 * Windowsホストへ届く経路が変わるため、両モード分をまとめてlistenする。
 *
 * - `127.0.0.1`: ミラーモード（`.wslconfig`の`networkingMode=mirrored`）用。
 *   このモードではWSL用仮想アダプタのIPへは到達できず（アダプタ自体はWindows側に
 *   残るがWSL VMとの通信には使われない）、WSLからの接続はWindowsホストの
 *   ループバックに届く（実機確認済み）
 * - WSL用のHyper-V仮想アダプタ（"vEthernet (WSL)"等、名前に"wsl"を含むもの）のIPv4:
 *   NATモード（WSL2の既定）用。Windowsホスト⇔WSL VM間の内部NATに閉じている
 *
 * どちらもLAN上の他端末からは到達できない。0.0.0.0にbindするとLAN全体へ露出するため使わない。
 */
function bridgeBindAddresses(): string[] {
  const addresses: string[] = ["127.0.0.1"];
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    if (!/wsl/i.test(name) || !entries) continue;
    for (const entry of entries) {
      if (entry.family === "IPv4" && !entry.internal) addresses.push(entry.address);
    }
  }
  return addresses;
}

export interface IpcServer {
  close(): void;
}

type ServeFetch = (req: Request) => Promise<Response>;

/** IpcHandlerをBun.serveのfetchの形へ合わせる */
function toServeFetch(handler: IpcHandler): ServeFetch {
  return async (req) => {
    const url = new URL(req.url);
    const res = await handler({
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers.toJSON(),
      body: await req.text(),
    });
    return new Response(res.body as BodyInit, { status: res.status, headers: res.headers });
  };
}

/** 直前のプロセスが生きているかを実際に繋ぎにいって判定する（生死不明を避けるため） */
async function isSocketLive(path: string): Promise<boolean> {
  try {
    const socket = await Bun.connect({ unix: path, socket: { data() {} } });
    socket.end();
    return true;
  } catch {
    return false;
  }
}

async function removeStaleSocket(path: string): Promise<void> {
  if (await isSocketLive(path)) {
    throw new Error(`socket ${path} is already in use by a live process`);
  }
  try {
    unlinkSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

function removeFileIfExists(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // すでに消えている等は無視
  }
}

/**
 * Bun.serveの既定のidleTimeout（10秒）を無効化する。`popup open --wait`・`--capture-stdout`は
 * ポップアップが閉じるまでレスポンスを返さない＝その間コネクションに一切データが流れないため、
 * 既定のままだと利用者がポップアップ内で10秒以上操作した時点でサーバー側から接続が切られ、
 * CLIが失敗扱いになる（fzf-niwaならローカルfzfへのフォールバックが走り、fzfが二重に起動する）。
 * 待ち時間の上限は利用者の操作次第でいくらでも伸びるので、上限そのものを設けない。
 * 詳細: docs/known-issues/long-waiting-ipc-request-is-cut-at-10-seconds.md
 */
const IPC_SERVE_IDLE_TIMEOUT = 0;

/**
 * WSLディストロからは path のUnix domain socketへ接続できないため、Windows限定で
 * ループバックとWSL用仮想アダプタのIPに追加でTCP listenする（bridgeBindAddresses参照）。
 * ポート番号は1つ目のlistenでOSに割り当てさせ、2つ目以降は同じ番号を別アドレスで使う
 * （CLIが1つのポート番号だけを見れば済むようにするため）。
 * bind失敗はbest effortで無視する（IPCサーバー本体を巻き込まないため）が、無言で
 * 握り潰すとWSLからCLIが繋がらない原因が分からなくなるため、成否は必ずログに出す
 */
function startWslBridge(fetch: ServeFetch): ReturnType<typeof Bun.serve>[] {
  const servers: ReturnType<typeof Bun.serve>[] = [];
  for (const hostname of bridgeBindAddresses()) {
    try {
      const server = Bun.serve({
        hostname,
        port: servers[0]?.port ?? 0,
        idleTimeout: IPC_SERVE_IDLE_TIMEOUT,
        fetch,
      });
      servers.push(server);
      console.log(`[bun] wsl bridge listening on ${hostname}:${server.port}`);
    } catch (err) {
      console.log(`[bun] failed to listen wsl bridge on ${hostname}: ${String(err)}`);
    }
  }
  return servers;
}

export async function createIpcServer(
  path: string,
  workspaceManager: WorkspaceManager,
  getCustomViews: () => ResolvedCustomViewConfig[] = () => [],
  activateWindow: (windowId?: WindowId | null) => void = () => {},
  browserBridge: BrowserBridge = UNAVAILABLE_BROWSER_BRIDGE,
  captureScreenshot: CaptureScreenshot = captureUrlScreenshot,
  getShellProfiles: () => ShellProfile[] = () => [],
  getLayouts: () => LayoutsConfig = () => ({}),
  increaseFontSize: () => number = () => 0,
  decreaseFontSize: () => number = () => 0,
  resetFontSize: () => number = () => 0,
  sendNotification: (opts: NiwaNotifyOptions) => void = () => {},
  getKeybindings: () => KeybindingsConfig = () => ({}),
  getConfigSummary: () => ConfigSummary = () => ({
    configFile: "",
    configFileLoaded: false,
    loadError: null,
    diagnostics: [],
    sections: [],
  }),
  windowOps: WindowOps = singleWindowOps(workspaceManager),
  setSidebarView: (viewId: string, windowId: WindowId | null) => void = () => {},
  listHoverButtons: (tabId: TabId) => Promise<HoverButtonListEntry[]> = async () => [],
  revealHoverButton: (tabId: TabId, position: HoverButtonPosition | null) => void = () => {},
  statusBarOps: StatusBarOps = UNAVAILABLE_STATUS_BAR,
): Promise<IpcServer> {
  // 置き場所（アプリケーションサポートディレクトリ）は初回起動時には存在しない。
  // 無いままlistenするとENOENTでIPCサーバーだけ起動に失敗する
  await mkdir(dirname(path), { recursive: true });
  await removeStaleSocket(path);
  // 前回のポートが残っているとCLIが古い（あるいは別プロセスが掴んだ）ポートへ繋ぎにいくため、
  // listenして書き直す前に必ず消す
  const portFile = bridgePortFilePath(path);
  removeFileIfExists(portFile);
  const fetch = toServeFetch(
    createIpcHandler({
      appVariant: APP_VARIANT,
      pid: process.pid,
      workspaceManager,
      getCustomViews,
      activateWindow,
      browserBridge,
      captureScreenshot: async (url) => {
        const result = await captureScreenshot(url);
        return result.ok ? { ok: true, data: await result.data.bytes() } : result;
      },
      getShellProfiles,
      getLayoutSource: () => createLayoutSource(getLayouts()),
      increaseFontSize,
      decreaseFontSize,
      resetFontSize,
      sendNotification,
      getKeybindings,
      getConfigSummary,
      windowOps,
      setSidebarView,
      listHoverButtons,
      revealHoverButton,
      statusBarOps,
    }),
  );
  // bun-typesはidleTimeoutをTCP側(hostname/port)の型にしか載せていないが、unixソケットでも効く。
  // 型の上ではunix指定時にidleTimeoutを渡せないため、型を通さないspreadで渡す
  const unixServeExtras: object = { idleTimeout: IPC_SERVE_IDLE_TIMEOUT };
  const server = Bun.serve({ unix: path, fetch, ...unixServeExtras });
  const tcpServers = process.platform === "win32" ? startWslBridge(fetch) : [];
  wslBridgePort = tcpServers[0]?.port ?? null;
  if (wslBridgePort !== null) await writeFile(portFile, String(wslBridgePort));
  let closed = false;
  return {
    close() {
      if (closed) return;
      closed = true;
      wslBridgePort = null;
      void server.stop();
      for (const tcpServer of tcpServers) void tcpServer.stop();
      removeFileIfExists(portFile);
      removeFileIfExists(path);
    },
  };
}
