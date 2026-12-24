// niwatermのサーバー（apps/server、ADR 0011）への接続。GUIと同じフレームの制御チャネルで繋ぎ、
// CLIの要求は`ipc.request`で投げる（server-connection.ts）。
// ソケットパスの解決ロジックはアプリ側のapps/desktop/ext/niwaterm-native/src/paths.rs・server_launch.rsと
// 同じ内容だが、CLIはRust拡張を使えないため、意図的に重複させている。
// 片方だけ変更すると接続できなくなるため、変更時は必ず両方を揃えること。
//
// WSL(NixOS等)からは、Windows側のUnix domain socketへ直接接続できない
// （9p/drvfs越しにソケットファイルとして扱えず、Linux側から見るとただの空のregular fileに
// なるため。実機検証済み）。そのためWSL上ではサーバーが追加でlistenしている
// TCPブリッジ（apps/server/src/bridge.rs）へ接続する。
//
// 開発中ビルド(niwaterm-wip)と普段遣いビルド(niwaterm-daily)を同時に動かすと
// ソケットパス・ブリッジポートがアプリ名別に分かれる。
// niwatermのタブの中では、サーバーが自分のNIWATERM_SOCKET/NIWATERM_BRIDGE_PORTを
// 環境変数として渡すため、それを最優先で使う。未設定（niwatermのタブ外から叩いた場合等）は
// 普段遣いインスタンスを見に行く。ソケットパスはアプリ名から決まるが、TCPブリッジのポートは
// OS任せの動的割り当てなので、サーバーが書き出したポートファイルを読んで解決する。
// TCPブリッジはhelloにサーバーが起動のたびに作るトークンを求めるので、ポートと同じく
// タブの中ではNIWATERM_BRIDGE_TOKENを、外では状態ディレクトリのbridge-tokenを読む。
//
// ディレクトリ名に使うのはアプリ名（APP_VARIANT、"niwaterm-daily"）そのもので、余計な
// サフィックスを付けると実在しないパスを見に行き、NIWATERM_SOCKET未設定の呼び出しが常に
// 接続失敗する（WSLブリッジポート側も同じ）。

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { ServerRejectedError } from "../../../packages/protocol/src/client";
import type { IpcCallParams } from "../../../packages/protocol/src/ipc";
import {
  findHost,
  HOSTS_FILE,
  parseHostAddress,
  parseHostsFile,
  type RemoteHost,
} from "../../../packages/core/remote-hosts";
import { HOST_ENV } from "./host-select";
import {
  callServer,
  requestServer,
  type ServerAddress,
  ServerUnreachableError,
} from "./server-connection";

/**
 * NIWATERM_SOCKET/NIWATERM_BRIDGE_PORT未設定時に見に行くインスタンス。既定は普段遣いのビルド。
 * ブリッジのポートは動的割り当てなので、タブ外から開発中ビルドへ繋ぎたいときに
 * ポート番号を調べて渡す手が使えないため、NIWATERM_APP_VARIANTで切り替えられるようにしている
 * （例: NIWATERM_APP_VARIANT=niwaterm-wip niwa ping）。
 * この変数はniwaterm自身がPTYへも注入するため、タブ内から叩けば自インスタンスを指す
 * （NIWATERM_BRIDGE_PORTが何らかの理由で空でも、ポートファイル経由で正しい接続先に届く）
 */
function defaultAppVariant(): string {
  return process.env["NIWATERM_APP_VARIANT"] || "niwaterm-daily";
}

function appSupportDir(): string {
  if (process.platform === "win32") {
    const appData = process.env["APPDATA"] ?? join(homedir(), "AppData", "Roaming");
    return join(appData, defaultAppVariant());
  }
  return join(homedir(), "Library", "Application Support", defaultAppVariant());
}

/** NIWATERM_SOCKET未設定時のフォールバック（普段遣いインスタンスのサーバーが待ち受けるソケット） */
export function ipcSocketPath(): string {
  return join(appSupportDir(), "server.sock");
}

/**
 * WSLからWindows側の`%APPDATA%`に対応するLinuxパスを解決する。
 * cmd.exeで実際の値を取り、wslpathでLinuxパスへ変換する（`/mnt/c`のマウント位置は
 * /etc/wsl.confのautomount.rootで変えられるため、自前で組み立てず変換コマンドに任せる）。
 * interopが無効な環境などで解決できなければnullを返す
 */
function windowsAppDataFromWsl(): string | null {
  try {
    // cwdがWSL側のパスのままだとcmd.exeがUNCパス警告をstderrへ出すが、stdoutの値は正しい
    const echo = Bun.spawnSync(["cmd.exe", "/c", "echo %APPDATA%"], { stderr: "ignore" });
    const appData = echo.stdout.toString().trim();
    // 未定義の環境変数はcmd.exeが"%APPDATA%"のまま出力する
    if (!echo.success || !appData || appData.startsWith("%")) return null;
    const converted = Bun.spawnSync(["wslpath", "-u", appData], { stderr: "ignore" });
    const path = converted.stdout.toString().trim();
    return converted.success && path ? path : null;
  } catch {
    return null;
  }
}

/**
 * niwatermのサーバーが書き出したTCPブリッジのポートファイル・トークンファイルを読む
 * （apps/server/src/bridge.rsのPORT_FILE・TOKEN_FILE参照）。
 * ブリッジのポートは他アプリとの衝突を避けるためOSに割り当てさせており固定値がないため、
 * NIWATERM_BRIDGE_PORTが渡っていない場合（niwatermのタブ外から叩いた場合）はこれで解決する。
 * ソケットと違いただのregular fileなので、DrvFs越しでもWSLから読める。
 * どのインスタンスを見るかはdefaultAppVariant()に従う。読めなかったものはnull
 */
function readBridgeFiles(): { port: number | null; token: string | null } {
  const appData = windowsAppDataFromWsl();
  if (!appData) return { port: null, token: null };
  const read = (name: string) => {
    try {
      return readFileSync(join(appData, defaultAppVariant(), name), "utf8").trim();
    } catch {
      return null;
    }
  };
  const port = Number(read("bridge-port"));
  return {
    port: Number.isInteger(port) && port > 0 ? port : null,
    token: read("bridge-token") || null,
  };
}

/** /proc/versionに"microsoft"を含むかどうかでWSL上かを判定する（is-wsl等でも使われる標準的な手法） */
function isWsl(): boolean {
  if (process.platform !== "linux") return false;
  try {
    return /microsoft/i.test(readFileSync("/proc/version", "utf8"));
  } catch {
    return false;
  }
}

/**
 * WSL2のデフォルトゲートウェイ（=Windowsホスト側のWSL用仮想アダプタのIP）を
 * /proc/net/routeから解決する。このIPはWSL VM再起動のたびに変わりうるため、
 * キャッシュせず毎回動的に読み直す。取得できない場合はnullを返す
 */
function wslDefaultGateway(): string | null {
  try {
    const route = readFileSync("/proc/net/route", "utf8");
    for (const line of route.split("\n").slice(1)) {
      const fields = line.trim().split(/\s+/);
      const destination = fields[1];
      const gatewayHex = fields[2];
      if (destination !== "00000000" || !gatewayHex || gatewayHex.length !== 8) continue;
      const bytes = gatewayHex.match(/../g);
      if (!bytes) continue;
      return bytes
        .reverse()
        .map((byte) => Number.parseInt(byte, 16))
        .join(".");
    }
    return null;
  } catch {
    return null;
  }
}

export type IpcEndpoint =
  | { kind: "unix"; path: string }
  | {
      kind: "tcp";
      hosts: string[];
      port: number;
      /** 応答元がこのアプリ名でなければ接続失敗として扱う（verifyAppVariant参照）。未指定なら確かめない */
      appVariant?: string;
      /** helloに載せるトークン。分からなければ載せずに繋ぎ、サーバーに断られる */
      token?: string;
    }
  /**
   * 別のPCのサーバーが開いたtailnetでの待ち受け（NIWATERM_SERVER_ADDRESS）。持ち主の確かめは
   * サーバーが接続元のアドレスで済ませるので、トークンは載せない
   */
  | { kind: "remote"; host: string; port: number }
  /** 接続先が特定できなかった場合。実際に繋ぎにいく前にreasonをそのままエラーとして返す */
  | { kind: "unavailable"; reason: string };

/**
 * WSLからWindowsホスト側のTCPブリッジへ届くアドレスの候補を、試す順に返す。
 * WSL2のネットワークモードによって到達経路が変わるが、どちらのモードかを
 * 同期的に確実に判定する手段がないため、両方を候補にして順に試す
 * （繋がらない側は即座に接続拒否になるので、実用上の遅延はない）。
 *
 * - `127.0.0.1`: ミラーモード（`.wslconfig`の`networkingMode=mirrored`）用。
 *   このモードではWSL用仮想アダプタのIP（=NATモードのゲートウェイ）へは到達できず、
 *   ループバック経由でWindowsホストのlistenに届く（実機確認済み）
 * - デフォルトゲートウェイ: NATモード（WSL2の既定）用。Windowsホスト側の
 *   WSL用仮想アダプタのIPにあたる
 */
function wslBridgeHosts(): string[] {
  const gateway = wslDefaultGateway();
  return gateway ? ["127.0.0.1", gateway] : ["127.0.0.1"];
}

/**
 * 接続先を解決する。WSL上ではUnix domain socketへ接続できないためTCPブリッジを使い、
 * それ以外（macOS・Windows実機）は従来通りUnix domain socketを使う。
 * niwatermのタブ内シェルから叩く場合はNIWATERM_SOCKET/NIWATERM_BRIDGE_PORTが
 * 自インスタンスの値に設定されているため、それを優先する（未設定時は普段遣い相当にフォールバック）
 */
export function resolveIpcEndpoint(): IpcEndpoint {
  const remote = process.env["NIWATERM_SERVER_ADDRESS"];
  if (remote) return parseServerAddress(remote);
  const host = process.env[HOST_ENV];
  if (host) return resolveHostEndpoint(host);
  if (isWsl()) {
    const envPort = Number(process.env["NIWATERM_BRIDGE_PORT"]);
    const files = envPort ? null : readBridgeFiles();
    const port = envPort || files?.port;
    if (!port) {
      return {
        kind: "unavailable",
        reason: `WSLからWindows側niwatermアプリ(${defaultAppVariant()})への接続先ポートが分かりませんでした。Windows側でアプリが起動しているか確認してください（起動していれば%APPDATA%\\${defaultAppVariant()}\\bridge-portが作られます）`,
      };
    }
    // ポートファイル由来なら、どのインスタンス宛てかは常に分かる。NIWATERM_BRIDGE_PORTを
    // 手で渡された場合はNIWATERM_APP_VARIANTも渡っているときだけ確かめる
    const appVariant = envPort
      ? process.env["NIWATERM_APP_VARIANT"] || undefined
      : defaultAppVariant();
    const token = (envPort ? process.env["NIWATERM_BRIDGE_TOKEN"] : files?.token) || undefined;
    return { kind: "tcp", hosts: wslBridgeHosts(), port, appVariant, token };
  }
  return { kind: "unix", path: process.env["NIWATERM_SOCKET"] || ipcSocketPath() };
}

/**
 * niwatermのウィンドウで足した接続先（状態ディレクトリの`hosts.json`）。読めなければ空
 */
export function readRemoteHosts(): RemoteHost[] {
  const dir = resolveStateDir();
  if (dir === null) return [];
  try {
    return parseHostsFile(readFileSync(join(dir, HOSTS_FILE), "utf8"));
  } catch {
    return [];
  }
}

/** 接続先のホストへの接続先 */
export function remoteHostEndpoint(host: RemoteHost): IpcEndpoint {
  return parseServerAddress(host.address);
}

/**
 * `--host`で指された接続先。niwatermのウィンドウで足した接続先の名前・idか、`host:port`
 */
export function resolveHostEndpoint(query: string): IpcEndpoint {
  const found = findHost(readRemoteHosts(), query);
  if (found) return remoteHostEndpoint(found);
  if (parseHostAddress(query)) return parseServerAddress(query);
  const known = readRemoteHosts().map((h) => h.name);
  return {
    kind: "unavailable",
    reason: `接続先「${query}」が見つかりません。niwatermのウィンドウで足した接続先の名前か、「ホスト:ポート」で指定してください${known.length > 0 ? `（足してある接続先: ${known.join(", ")}）` : ""}`,
  };
}

/**
 * `host:port`（IPv6は`[addr]:port`）を接続先にする。形が違えば`unavailable`
 */
export function parseServerAddress(text: string): IpcEndpoint {
  const m = /^(?:\[([^\]]+)\]|([^:[\]]+)):(\d+)$/u.exec(text.trim());
  const port = Number(m?.[3]);
  const host = m?.[1] ?? m?.[2];
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      kind: "unavailable",
      reason: `NIWATERM_SERVER_ADDRESSは「ホスト:ポート」の形で指定してください（例: 100.64.0.1:47321、my-pc:47321）: ${text}`,
    };
  }
  return { kind: "remote", host, port };
}

/**
 * WSLのドライブマウント経由のパス（`/mnt/c/Users/...`）をWindows側の絶対パス
 * （`C:\Users\...`）へ戻す。ドライブマウント配下はディストロの9p名前空間には現れず、
 * UNC形式にするとWindows側から辿れないため、UNCより先にこちらで畳む。
 * 形が違えばnull（`/etc/wsl.conf`でマウント先を変えている環境も同様）。
 * packages/core/wsl-cwd.tsのwslMountPathToWindowsPathと**意図的に重複**しているので、変更時は両方揃えること
 */
function toWindowsDrivePath(path: string): string | null {
  const m = /^\/mnt\/([A-Za-z])(\/.*)?$/.exec(path);
  if (!m) return null;
  const [, drive, rest] = m;
  return `${drive.toUpperCase()}:${(rest ?? "/").replaceAll("/", "\\")}`;
}

/**
 * WSL上のCLIからTCPブリッジ経由でWindows側アプリへcwdを渡す際、Linux絶対パス
 * （例: /home/eetann/proj）のままだとWindows側のBun.spawnがそのパスを解決できず
 * ENOENTになる（実機確認済み）。WSLディストロの9pマウント経由でWindowsから参照できる
 * \\wsl.localhost\<distro>\... 形式のUNCパスへ変換する。ドライブマウント配下
 * （/mnt/c/...）だけはWindows側のドライブそのものなのでドライブレターへ戻す。
 * WSLブリッジ以外（macOS・Windows実機からの直接接続）やWSL_DISTRO_NAME未設定、
 * 絶対パスでない場合はそのまま返す（変換できない時に無理に書き換えない）。
 *
 * niwaterm側へディレクトリのパスを渡すときと、niwaterm側が持つパスと突き合わせるときの
 * 両方で通す（`worktree open`の「同じワークツリーのBoardが既に開いているか」判定）。
 * 片方だけ通すと同じディレクトリが別物として扱われる
 */
export function toAppAccessiblePath(endpoint: IpcEndpoint, path: string): string {
  if (endpoint.kind !== "tcp") return path;
  const drivePath = toWindowsDrivePath(path);
  if (drivePath !== null) return drivePath;
  const distro = process.env["WSL_DISTRO_NAME"];
  if (!distro || !path.startsWith("/")) return path;
  return `\\\\wsl.localhost\\${distro}${path.replaceAll("/", "\\")}`;
}

/** 要求のパスとクエリ。HTTPのURLの形で組み、`ipc.request`へ載せるときにパスとクエリへ分ける */
function ipcUrl(_endpoint: IpcEndpoint, path: string): string {
  return `http://localhost${path}`;
}

/**
 * 呼び出し元タブのidを全リクエストへ載せる。niwatermが複数のOSウィンドウを開けるため、
 * 「今のウィンドウ」を対象にする操作（workspace new・popup open等）の宛先をアプリ側が
 * 決められるようにする。niwatermの外から実行した場合は付かず、フォーカス中ウィンドウが対象になる
 */
function withScopeHeader(init: RequestInit): RequestInit {
  const tabId = process.env["NIWATERM_TAB_ID"];
  if (!tabId) return init;
  const headers = new Headers(init.headers);
  headers.set("x-niwaterm-tab-id", tabId);
  return { ...init, headers };
}

function ipcFetchInit(_endpoint: IpcEndpoint, init: RequestInit = {}): RequestInit {
  return withScopeHeader(init);
}

/** ipcUrl()のURLとRequestInitを、`ipc.request`のparamsへ直す */
function toIpcCallParams(url: string, init: RequestInit): IpcCallParams {
  const target = new URL(url);
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((value, key) => {
    headers[key] = value;
  });
  return {
    method: init.method ?? "GET",
    path: target.pathname,
    query: Object.fromEntries(target.searchParams),
    headers,
    body: typeof init.body === "string" ? init.body : "",
  };
}

/**
 * IPCリクエストのタイムアウト。アプリが起動していない・終了後の古い接続先情報が残っている
 * 場合に無限に待たないための保険。WSLのミラーモードでは、誰もlistenしていないポートへの接続が
 * 接続拒否ではなく無応答になることがあり、これが無いとCLIがハングする（実機で遭遇）。
 * IPCの操作はいずれも短時間で終わる想定なのでこの長さで足りるが、応答までの時間が
 * 利用者の操作次第で伸びるリクエストだけは例外扱いする（waitPostJson参照）
 */
const IPC_TIMEOUT_MS = 10_000;

/** 応答元インスタンスのアプリ名を載せるヘッダ（packages/core/ipc-handler.tsのAPP_VARIANT_HEADERと揃えること） */
const APP_VARIANT_HEADER = "x-niwaterm-app-variant";

/** 狙っているインスタンスのアプリ名を伝えるヘッダ（packages/core/ipc-handler.tsのEXPECTED_APP_VARIANT_HEADERと揃えること） */
const EXPECTED_APP_VARIANT_HEADER = "x-niwaterm-expected-app-variant";

/**
 * 狙っているインスタンスのアプリ名をヘッダへ載せる。応答を見てからverifyAppVariantで弾くだけだと、
 * 別インスタンスでリクエストが処理された後になるため、サーバー側で処理前に断らせる
 */
function withExpectedAppVariant(endpoint: IpcEndpoint, init: RequestInit): RequestInit {
  if (endpoint.kind !== "tcp" || endpoint.appVariant === undefined) return init;
  const headers = new Headers(init.headers);
  headers.set(EXPECTED_APP_VARIANT_HEADER, endpoint.appVariant);
  return { ...init, headers };
}

/** 応答元が狙ったインスタンスでなかったことを表す。describeErrorで文言を組み立てる */
export class AppVariantMismatchError extends Error {
  constructor(
    readonly expected: string,
    readonly actual: string | null,
  ) {
    super(`expected ${expected}, but got ${actual ?? "unknown"}`);
    this.name = "AppVariantMismatchError";
  }
}

/**
 * TCPブリッジの応答元が狙ったインスタンスかを確かめる。ブリッジのポートはOS任せで割り当てるため、
 * 強制終了したインスタンスのbridge-portが残っていると、同じポートを後から掴んだ別インスタンス
 * （例: wip宛てのつもりがdaily）へ繋がってしまう。ヘッダが無い応答も、ヘッダを付ける前の
 * 古いビルドか無関係なサーバーなので弾く
 */
export function verifyAppVariant(endpoint: IpcEndpoint, res: Response): void {
  if (endpoint.kind !== "tcp" || endpoint.appVariant === undefined) return;
  const actual = res.headers.get(APP_VARIANT_HEADER);
  if (actual !== endpoint.appVariant)
    throw new AppVariantMismatchError(endpoint.appVariant, actual);
}

/**
 * 実際に使うタイムアウト。シェル補完のように「すぐ応答が無いなら候補ゼロで構わない」呼び出しは
 * 10秒待つとタブキーを押した手が止まってしまうため、呼び出し側から短くできるようにしている
 */
let ipcTimeoutMs: number = IPC_TIMEOUT_MS;

/** IPC_TIMEOUT_MSより短い上限で打ち切りたい呼び出し元（completion/）向け */
export function setIpcTimeoutMs(ms: number): void {
  ipcTimeoutMs = ms;
}

/**
 * サーバーへ要求を投げる。TCPブリッジは接続先ホストの候補が複数あり（wslBridgeHosts参照）、
 * どれが有効かは実際に繋いでみないと分からないため、接続に失敗したら次のホストを試す。
 * 全候補で失敗したら最後のエラーを、サーバーに断られたらそのエラーをそのまま投げ、
 * 呼び出し側のcatchでdescribeError()に渡す
 */
async function ipcFetch(
  endpoint: IpcEndpoint,
  url: string,
  init: RequestInit,
  timeoutMs: number | null = ipcTimeoutMs,
): Promise<Response> {
  if (endpoint.kind === "unavailable") throw new Error(endpoint.reason);
  const params = toIpcCallParams(url, withExpectedAppVariant(endpoint, init));
  const addresses = serverAddresses(endpoint);
  let lastError: unknown;
  for (const address of addresses) {
    let res: Response;
    try {
      res = await requestServer(address, params, timeoutMs);
    } catch (err) {
      // 断られたのはサーバーへ届いた答えなので、ほかのホストを試すと理由を上書きしてしまう
      if (err instanceof ServerRejectedError) throw err;
      lastError = err;
      continue;
    }
    verifyAppVariant(endpoint, res);
    return res;
  }
  throw lastError;
}

/**
 * 応答までの時間が利用者の操作次第でいくらでも伸びるリクエスト（waitPostJson）を投げる前に、
 * 疎通できるホストを1つへ絞り込む。ipcFetchはTCPブリッジのホスト候補を順に試すが、
 * タイムアウトを外した状態で1つ目が無応答だと2つ目へ移れず永久に止まる
 * （ミラーモードでは誰もlistenしていないポートへの接続が接続拒否ではなく無応答になる）。
 * pingは通常のタイムアウト付きで投げられるので、これで生きているホストを先に確定させる。
 * unix socketは接続先が死んでいれば繋ぐのが即座に失敗するため絞り込みは不要
 */
async function pinReachableHost(endpoint: IpcEndpoint): Promise<IpcEndpoint> {
  if (endpoint.kind !== "tcp") return endpoint;
  let lastError = "";
  for (const host of endpoint.hosts) {
    const candidate: IpcEndpoint = { ...endpoint, hosts: [host] };
    const result = await pingNiwaterm(candidate);
    if (result.ok) return candidate;
    lastError = result.error;
  }
  return { kind: "unavailable", reason: lastError };
}

/**
 * 接続失敗の原因をわかりやすい文言に差し替える。
 * unix socket: ソケット未存在・プロセス不在・不正ファイルはどれも繋げない（ServerUnreachableError）ので、
 * 原因（サーバー未起動の可能性）を示す文言にする。
 * tcp（WSLブリッジ）: 接続拒否・タイムアウトいずれもWindows側アプリ未起動、または
 * 古いバージョンでTCPブリッジ自体が存在しない可能性を示す文言にする。
 */
function describeError(endpoint: IpcEndpoint, err: unknown): string {
  if (endpoint.kind === "unavailable") return endpoint.reason;
  if (endpoint.kind === "remote") return describeRemoteError(endpoint, err);
  if (err instanceof ServerRejectedError) {
    if (err.reason === "auth") {
      return `niwatermのサーバーに接続を断られました。WSLからの接続に使うトークンが合いません（${err.message}）。niwatermのタブの外から叩いている場合は、%APPDATA%\\${defaultAppVariant()}\\bridge-tokenを読めるか確認してください`;
    }
    return `niwa CLIとniwatermのサーバーの版が合わないため、繋げませんでした（${err.message}）。niwatermと同じ版のniwaを使ってください`;
  }
  if (endpoint.kind === "unix") {
    if (err instanceof ServerUnreachableError) {
      return `niwatermのサーバー（${endpoint.path}）へ繋げませんでした。niwatermが起動していない可能性があります。起動してから再実行してください`;
    }
    return String(err);
  }
  const targets = endpoint.hosts.map((host) => `${host}:${endpoint.port}`).join(" / ");
  if (err instanceof AppVariantMismatchError) {
    return `WSLから${targets}へ繋ぎましたが、応答したのは${err.expected}ではなく${err.actual ?? "別のアプリ"}でした。${err.expected}が終了していて、残っていたbridge-portのポートを別のアプリが使っている可能性があります（${err.expected}を起動し直してください）`;
  }
  if (err instanceof Error && err.name === "TimeoutError") {
    // アプリを閉じてもポートファイルは残る（ソケットと同様、掃除は次回起動時）。
    // 誰もlistenしていないポートへの接続がミラーモードでは無応答になるため、ここに来る
    return `WSLからWindows側niwatermアプリ(${targets})が応答しませんでした。アプリが終了している可能性があります（${defaultAppVariant()}を起動し直してください）`;
  }
  return `WSLからWindows側niwatermアプリ(${targets})へ接続できませんでした。Windows側でアプリが起動しているか確認してください（${String(err)}）`;
}

/** 別のPCのサーバーへ繋げなかった理由 */
function describeRemoteError(
  endpoint: Extract<IpcEndpoint, { kind: "remote" }>,
  err: unknown,
): string {
  const target = `${endpoint.host}:${endpoint.port}`;
  if (err instanceof ServerRejectedError) {
    if (err.reason === "auth") {
      return `${target}のniwatermのサーバーに接続を断られました。ホストPCと同じTailscaleのアカウントでログインしたデバイスから繋いでください（${err.message}）`;
    }
    return `niwa CLIと${target}のniwatermのサーバーの版が合わないため、繋げませんでした（${err.message}）。ホストPCのniwatermと同じ版のniwaを使ってください`;
  }
  if (err instanceof Error && err.name === "TimeoutError") {
    return `${target}のniwatermのサーバーが応答しませんでした。ホストPCが起動していてTailscaleに繋がっているか確かめてください`;
  }
  if (!(err instanceof ServerUnreachableError)) return String(err);
  return `${target}のniwatermのサーバーへ繋げませんでした。ホストPCで「niwa server remote open」を実行してあるか、Tailscaleに繋がっているか確かめてください（${String(err)}）`;
}

/** 接続先の候補。TCPブリッジはホストの候補を順に試す（wslBridgeHosts参照） */
function serverAddresses(endpoint: IpcEndpoint): ServerAddress[] {
  if (endpoint.kind === "unavailable") return [];
  if (endpoint.kind === "remote") return [{ hostname: endpoint.host, port: endpoint.port }];
  return endpoint.kind === "unix"
    ? [{ unix: endpoint.path }]
    : endpoint.hosts.map((hostname) => ({ hostname, port: endpoint.port, token: endpoint.token }));
}

export type ServerCallResult =
  | { ok: true; result: unknown }
  | { ok: false; error: string; /** サーバーへ繋げなかった（居ない） */ unreachable: boolean };

/**
 * サーバーの制御チャネルの`method`を直接呼ぶ（`ipc.request`を通さない、サーバー自体の操作）。
 * 繋げなかったときは`unreachable`をtrueにして返す
 */
export async function callServerMethod(
  endpoint: IpcEndpoint,
  method: string,
  params?: unknown,
): Promise<ServerCallResult> {
  if (endpoint.kind === "unavailable") {
    return { ok: false, error: endpoint.reason, unreachable: true };
  }
  let lastError: unknown;
  for (const address of serverAddresses(endpoint)) {
    try {
      return { ok: true, result: await callServer(address, method, params, ipcTimeoutMs) };
    } catch (err) {
      lastError = err;
      if (err instanceof ServerRejectedError) break;
    }
  }
  return {
    ok: false,
    error: describeError(endpoint, lastError),
    unreachable:
      lastError instanceof ServerUnreachableError ||
      (lastError instanceof Error && lastError.name === "TimeoutError"),
  };
}

/**
 * 狙っているインスタンスの状態ディレクトリ（サーバーのソケット・`server-processes.json`の置き場所）。
 * WSLからはWindows側の`%APPDATA%`の下を見る。解決できなければnull
 */
export function resolveStateDir(): string | null {
  if (isWsl()) {
    const appData = windowsAppDataFromWsl();
    return appData ? join(appData, defaultAppVariant()) : null;
  }
  const socket = process.env["NIWATERM_SOCKET"];
  return socket ? dirname(socket) : appSupportDir();
}

/** WSLからWindows側のサーバーを扱っているか（プロセスの止め方がWindowsのものになる） */
export function targetsWindowsFromWsl(): boolean {
  return isWsl();
}

export type PingResult = { ok: true; pid: number } | { ok: false; error: string };

export async function pingNiwaterm(endpoint: IpcEndpoint): Promise<PingResult> {
  try {
    const res = await ipcFetch(endpoint, ipcUrl(endpoint, "/ping"), ipcFetchInit(endpoint));
    if (!res.ok) return { ok: false, error: `unexpected status ${res.status}` };
    const body = (await res.json()) as { pid?: unknown };
    if (typeof body.pid !== "number") return { ok: false, error: "malformed response" };
    return { ok: true, pid: body.pid };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

export type TileId = string;
export type TabId = string;

export interface TileLeafSummary {
  kind: "leaf";
  id: TileId;
  tabIds: TabId[];
  activeTabId: TabId;
}

export interface TileSplitSummary {
  kind: "split";
  id: TileId;
  direction: "row" | "column";
  ratio: number;
  first: TileSummary;
  second: TileSummary;
}

export type TileSummary = TileLeafSummary | TileSplitSummary;

export type BoardId = string;

export interface BoardListEntry {
  boardId: BoardId;
  active: boolean;
  focusedTileId: TileId;
  layout: TileSummary;
  /** ユーザー・レイアウトプリセットが付けたタブ名。未設定のタブは含まれない */
  tabNames: Record<TabId, string>;
  /** ユーザー・CLIが明示的に付けたBoard名（`board rename`）。未設定はnull */
  name: string | null;
  /** 名前を付けていないBoardへ設定（board.naming）が自動で付けた名前。付けられなければnull */
  autoName: string | null;
  /** 紐づくレイアウトプリセットと起動時の組み直し方（board startup / layout apply --startup）。未設定はnull */
  startup: { preset: string; restoreMode: "layout" | "restore" } | null;
  /** 紐づくgitワークツリーの絶対パス（`board worktree set`・`worktree new`・`worktree open`）。未設定はnull */
  worktreePath: string | null;
  /** 紐づけ先のディレクトリが見つからないか。紐づけの無いBoardは常にfalse */
  worktreeMissing: boolean;
  /** ユーザーが付けた作業フェーズ（`board phase set`）。未設定はnull */
  phase: string | null;
}

export interface WorkspaceListEntry {
  workspaceId: string;
  active: boolean;
  /** Boardが1つも無いWorkspaceではnull */
  activeBoardId: BoardId | null;
  /** このWorkspaceが持つ全Board（ADR 0006）。単一Boardの場合が大半 */
  boards: BoardListEntry[];
  name: string | null;
}

export type ListResult =
  | { ok: true; workspaces: WorkspaceListEntry[] }
  | { ok: false; error: string };

export async function listWorkspaces(endpoint: IpcEndpoint): Promise<ListResult> {
  try {
    const res = await ipcFetch(endpoint, ipcUrl(endpoint, "/list"), ipcFetchInit(endpoint));
    if (!res.ok) return { ok: false, error: `unexpected status ${res.status}` };
    const body = (await res.json()) as { workspaces?: unknown };
    if (!Array.isArray(body.workspaces)) return { ok: false, error: "malformed response" };
    return { ok: true, workspaces: body.workspaces as WorkspaceListEntry[] };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

// `/list-tree`の形。正本は@niwaterm/configのNiwaListTree（niwa.list()と同じ形）。
// CLIは@niwaterm/configに依存しないため、ここへ書き写している。変更時は両方揃えること
export interface ListTree {
  workspaces: ListTreeWorkspace[];
}

export interface ListTreeWorkspace {
  id: string;
  name: string | null;
  active: boolean;
  boards: ListTreeBoard[];
}

export interface ListTreeBoard {
  id: BoardId;
  name: string | null;
  autoName: string | null;
  active: boolean;
  phase: string | null;
  worktreePath: string | null;
  worktreeMissing: boolean;
  startup: { preset: string; restoreMode: "layout" | "restore" } | null;
  layout: ListTreeLayoutNode;
  tiles: ListTreeTile[];
  tabs: ListTreeTab[];
}

export type ListTreeLayoutNode =
  | { kind: "leaf"; id: TileId }
  | {
      kind: "split";
      id: TileId;
      orientation: "horizontal" | "vertical";
      ratio: number;
      first: ListTreeLayoutNode;
      second: ListTreeLayoutNode;
    };

export interface ListTreeTile {
  id: TileId;
  name: string | null;
  focused: boolean;
  zoomed: boolean;
  activeTabId: TabId;
  tabIds: TabId[];
}

export interface ListTreeTab {
  id: TabId;
  tileId: TileId;
  kind: "terminal" | "browser";
  name: string | null;
  active: boolean;
  cwd: string | null;
  url: string | null;
  exited: boolean;
  autoZoom: boolean;
  vars: Record<string, string>;
}

export type ListTreeResult = { ok: true; tree: ListTree } | { ok: false; error: string };

export async function getListTree(
  endpoint: IpcEndpoint,
  timeoutMs?: number,
): Promise<ListTreeResult> {
  try {
    const res = await ipcFetch(
      endpoint,
      ipcUrl(endpoint, "/list-tree"),
      ipcFetchInit(endpoint),
      timeoutMs,
    );
    if (!res.ok) return { ok: false, error: `unexpected status ${res.status}` };
    const body = (await res.json()) as { workspaces?: unknown };
    if (!Array.isArray(body.workspaces)) return { ok: false, error: "malformed response" };
    return { ok: true, tree: body as ListTree };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

export type WorkspaceId = string;

export type WindowId = string;

export interface WindowListEntry {
  windowId: WindowId;
  /** 前回の状態を復元し、終了時にも書き戻すメインウィンドウか。falseなら一時ウィンドウ */
  persistent: boolean;
  /** 最後にフォーカスされたウィンドウか。id省略時の操作対象になる */
  focused: boolean;
  workspaceIds: WorkspaceId[];
  activeWorkspaceId: WorkspaceId;
  /** ユーザーが付けたワークスペース名。未設定のワークスペースは含まれない */
  workspaceNames: Record<WorkspaceId, string>;
}

export type ListWindowsResult =
  | { ok: true; windows: WindowListEntry[] }
  | { ok: false; error: string };

export async function listWindows(endpoint: IpcEndpoint): Promise<ListWindowsResult> {
  try {
    const res = await ipcFetch(endpoint, ipcUrl(endpoint, "/windows"), ipcFetchInit(endpoint));
    if (!res.ok) return { ok: false, error: `unexpected status ${res.status}` };
    const body = (await res.json()) as { windows?: unknown };
    if (!Array.isArray(body.windows)) return { ok: false, error: "malformed response" };
    return { ok: true, windows: body.windows as WindowListEntry[] };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

export type NewWindowResult = { ok: true; windowId: WindowId } | { ok: false; error: string };

export function newWindow(endpoint: IpcEndpoint, cwd?: string): Promise<NewWindowResult> {
  return postJson<{ ok: true; windowId: WindowId }>(
    endpoint,
    "/new-window",
    cwd !== undefined ? { cwd } : {},
  );
}

export type CloseWindowResult = { ok: true } | { ok: false; error: string };

export function closeWindow(endpoint: IpcEndpoint, windowId: WindowId): Promise<CloseWindowResult> {
  return postJson<{ ok: true }>(endpoint, "/close-window", { windowId });
}

/** `--tile`等を省略した時に使う「今の対象」。ワークスペースからタブまで一式が揃う */
export interface ResolvedTarget {
  workspaceId: WorkspaceId;
  boardId: BoardId;
  tileId: TileId;
  tabId: TabId;
  /** tabIdがポップアップのタブか。ポップアップはBoardに属さず、boardIdはアクティブBoardを指す */
  popup: boolean;
}

export type ResolveTargetResult =
  | { ok: true; target: ResolvedTarget }
  | { ok: false; error: string };

/**
 * 省略された対象IDの既定値をniwatermへ問い合わせる。`scopeTabId`を起点にその所属
 * ワークスペース・Board・タイルを返し、渡さない場合や見つからない場合は
 * アクティブなワークスペースのフォーカス中タイル・アクティブタブを返す。
 * 呼び出し側の使い方はresolve-target.tsのresolveTargetIds参照
 */
export async function resolveTarget(
  endpoint: IpcEndpoint,
  scopeTabId?: string,
): Promise<ResolveTargetResult> {
  const query = scopeTabId ? `?tabId=${encodeURIComponent(scopeTabId)}` : "";
  try {
    const res = await ipcFetch(
      endpoint,
      ipcUrl(endpoint, `/resolve-target${query}`),
      ipcFetchInit(endpoint),
    );
    const body = (await res.json().catch(() => null)) as
      | (Partial<ResolvedTarget> & {
          error?: unknown;
        })
      | null;
    if (
      res.ok &&
      typeof body?.workspaceId === "string" &&
      typeof body.boardId === "string" &&
      typeof body.tileId === "string" &&
      typeof body.tabId === "string"
    ) {
      return {
        ok: true,
        target: {
          workspaceId: body.workspaceId,
          boardId: body.boardId,
          tileId: body.tileId,
          tabId: body.tabId,
          popup: body.popup === true,
        },
      };
    }
    const error = typeof body?.error === "string" ? body.error : `unexpected status ${res.status}`;
    return { ok: false, error };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

export type SendKeysResult = { ok: true } | { ok: false; error: string };

export async function sendKeys(
  endpoint: IpcEndpoint,
  tabId: string,
  keys: string[],
): Promise<SendKeysResult> {
  try {
    const res = await ipcFetch(
      endpoint,
      ipcUrl(endpoint, "/send-keys"),
      ipcFetchInit(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tabId, keys }),
      }),
    );
    if (res.ok) return { ok: true };
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    const error = typeof body?.error === "string" ? body.error : `unexpected status ${res.status}`;
    return { ok: false, error };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

export type SplitOrientation = "horizontal" | "vertical";

/** POST（`{ok:true}`系）呼び出しの共通処理。成功時はbodyをそのまま返す */
async function postJson<T extends { ok: boolean }>(
  endpoint: IpcEndpoint,
  path: string,
  body: unknown,
  timeoutMs: number | null = ipcTimeoutMs,
): Promise<T | { ok: false; error: string }> {
  try {
    const res = await ipcFetch(
      endpoint,
      ipcUrl(endpoint, path),
      ipcFetchInit(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      timeoutMs,
    );
    const parsed = (await res.json().catch(() => null)) as (T | { error?: unknown }) | null;
    if (res.ok && parsed) return parsed as T;
    const error =
      parsed && typeof (parsed as { error?: unknown }).error === "string"
        ? (parsed as { error: string }).error
        : `unexpected status ${res.status}`;
    return { ok: false, error };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

/**
 * レスポンスが返るまで待ち続けるリクエスト用のpostJson。IPC_TIMEOUT_MSは「アプリが起動して
 * いないのに待ち続ける」のを防ぐ保険だが、`popup open --wait`のように利用者がポップアップを
 * 閉じるまでレスポンスが返らないリクエストでは、待ち時間の上限そのものが決められない
 * （fzfで選び終えるまで何分かかってもおかしくない）。上限を当てると、ポップアップが開いたまま
 * CLIだけが失敗し、呼び出し元がフォールバックへ進む（fzf-niwaならfzfが二重に起動する）。
 * 代わりにpinReachableHostで疎通を先に確かめ、接続先が無応答のまま永久に止まるのを防ぐ。
 * 詳細: docs/known-issues/long-waiting-ipc-request-is-cut-at-10-seconds.md
 */
async function waitPostJson<T extends { ok: boolean }>(
  endpoint: IpcEndpoint,
  path: string,
  body: unknown,
): Promise<T | { ok: false; error: string }> {
  return postJson<T>(await pinReachableHost(endpoint), path, body, null);
}

export type SplitTileResult =
  | { ok: true; tileId: TileId; tabId: TabId }
  | { ok: false; error: string };

export function splitTile(
  endpoint: IpcEndpoint,
  tileId: TileId,
  orientation: SplitOrientation,
  cwd?: string,
): Promise<SplitTileResult> {
  const body: { tileId: TileId; orientation: SplitOrientation; cwd?: string } = {
    tileId,
    orientation,
  };
  if (cwd !== undefined) body.cwd = toAppAccessiblePath(endpoint, cwd);
  return postJson(endpoint, "/split-tile", body);
}

export type NewTabResult = { ok: true; tabId: TabId } | { ok: false; error: string };

export function newTab(
  endpoint: IpcEndpoint,
  tileId: TileId,
  url?: string,
  customView?: boolean,
  shellProfileId?: string,
  cwd?: string,
  customViewId?: string,
  name?: string,
): Promise<NewTabResult> {
  const body: {
    tileId: TileId;
    url?: string;
    customView?: boolean;
    customViewId?: string;
    shellProfileId?: string;
    cwd?: string;
    name?: string;
  } = { tileId };
  if (url !== undefined) body.url = url;
  if (customView !== undefined) body.customView = customView;
  if (customViewId !== undefined) body.customViewId = customViewId;
  if (shellProfileId !== undefined) body.shellProfileId = shellProfileId;
  if (cwd !== undefined) body.cwd = toAppAccessiblePath(endpoint, cwd);
  if (name !== undefined) body.name = name;
  return postJson(endpoint, "/new-tab", body);
}

export type NewWorkspaceResult = { ok: true; workspaceId: string } | { ok: false; error: string };

export function newWorkspace(endpoint: IpcEndpoint): Promise<NewWorkspaceResult> {
  return postJson(endpoint, "/new-workspace", {});
}

export type SwitchWorkspaceResult = { ok: true } | { ok: false; error: string };

export function switchWorkspace(
  endpoint: IpcEndpoint,
  workspaceId: string,
): Promise<SwitchWorkspaceResult> {
  return postJson(endpoint, "/switch-workspace", { workspaceId });
}

export type CloseWorkspaceResult = { ok: true } | { ok: false; error: string };

export function closeWorkspace(
  endpoint: IpcEndpoint,
  workspaceId: string,
): Promise<CloseWorkspaceResult> {
  return postJson(endpoint, "/close-workspace", { workspaceId });
}

export type RenameWorkspaceResult = { ok: true } | { ok: false; error: string };

export function renameWorkspace(
  endpoint: IpcEndpoint,
  workspaceId: string,
  name: string,
): Promise<RenameWorkspaceResult> {
  return postJson(endpoint, "/rename-workspace", { workspaceId, name });
}

export type MoveWorkspaceResult = { ok: true } | { ok: false; error: string };

export function moveWorkspace(
  endpoint: IpcEndpoint,
  workspaceId: string,
  direction: "up" | "down",
): Promise<MoveWorkspaceResult> {
  return postJson(endpoint, "/move-workspace", { workspaceId, direction });
}

export type MoveBoardResult = { ok: true } | { ok: false; error: string };

export function moveBoard(
  endpoint: IpcEndpoint,
  boardId: string,
  direction: "up" | "down",
): Promise<MoveBoardResult> {
  return postJson(endpoint, "/move-board", { boardId, direction });
}

export type MoveBoardToWorkspaceResult = { ok: true } | { ok: false; error: string };

export function moveBoardToWorkspace(
  endpoint: IpcEndpoint,
  boardId: string,
  workspaceId: string,
): Promise<MoveBoardToWorkspaceResult> {
  return postJson(endpoint, "/move-board-to-workspace", { boardId, workspaceId });
}

export type NewBoardResult = { ok: true; boardId: string } | { ok: false; error: string };

export interface NewBoardOptions {
  workspaceId?: string;
  /** 最初のタブの作業ディレクトリ */
  cwd?: string;
  /** falseなら作るだけでアクティブにしない（`worktree new --open board`の裏作成） */
  activate?: boolean;
  /** 対応するgitワークツリーの絶対パス。`worktree open`が既存Boardを見つける判定キーになる */
  worktreePath?: string;
  /** Boardの表示名。空文字列は名前なし（設定board.namingによる自動名）として扱う */
  name?: string;
}

export function newBoard(
  endpoint: IpcEndpoint,
  opts: NewBoardOptions = {},
): Promise<NewBoardResult> {
  const body: {
    workspaceId?: string;
    cwd?: string;
    activate?: boolean;
    worktreePath?: string;
    name?: string;
  } = {};
  if (opts.workspaceId !== undefined) body.workspaceId = opts.workspaceId;
  if (opts.cwd !== undefined) body.cwd = toAppAccessiblePath(endpoint, opts.cwd);
  if (opts.activate !== undefined) body.activate = opts.activate;
  if (opts.worktreePath !== undefined) {
    body.worktreePath = toAppAccessiblePath(endpoint, opts.worktreePath);
  }
  if (opts.name !== undefined) body.name = opts.name;
  return postJson(endpoint, "/new-board", body);
}

export type SwitchBoardResult = { ok: true } | { ok: false; error: string };

export function switchBoard(endpoint: IpcEndpoint, boardId: string): Promise<SwitchBoardResult> {
  return postJson(endpoint, "/switch-board", { boardId });
}

export type CloseBoardResult = { ok: true } | { ok: false; error: string };

export function closeBoard(endpoint: IpcEndpoint, boardId: string): Promise<CloseBoardResult> {
  return postJson(endpoint, "/close-board", { boardId });
}

export type RenameBoardResult = { ok: true } | { ok: false; error: string };

export function renameBoard(
  endpoint: IpcEndpoint,
  boardId: string,
  name: string,
): Promise<RenameBoardResult> {
  return postJson(endpoint, "/rename-board", { boardId, name });
}

export interface ShellProfileEntry {
  id: string;
  name: string;
  command: string;
}

export type ListShellProfilesResult =
  | { ok: true; profiles: ShellProfileEntry[] }
  | { ok: false; error: string };

export async function listShellProfiles(endpoint: IpcEndpoint): Promise<ListShellProfilesResult> {
  try {
    const res = await ipcFetch(
      endpoint,
      ipcUrl(endpoint, "/shell-profiles"),
      ipcFetchInit(endpoint),
    );
    const body = (await res.json().catch(() => null)) as {
      profiles?: unknown;
      error?: unknown;
    } | null;
    if (res.ok && Array.isArray(body?.profiles)) {
      return { ok: true, profiles: body.profiles as ShellProfileEntry[] };
    }
    const error = typeof body?.error === "string" ? body.error : `unexpected status ${res.status}`;
    return { ok: false, error };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

export interface KeybindEntry {
  /** noPrefix:falseならprefix入力後の2打目キー、trueならキー表記そのもの */
  key: string;
  /** アクション名。関数ハンドラは"function" */
  action: string;
  /** niwaterm.config.tsのniwa.keybindに渡した説明。未指定はundefined */
  description?: string;
  repeat: boolean;
  noPrefix: boolean;
  /** コピーモードの表のエントリなら"copy"（検索入力中の表は"copy-search"）。prefix・directの表は省略 */
  mode?: "copy" | "copy-search";
}

export type ListKeybindingsResult =
  | { ok: true; prefix: string | null; repeatTimeoutMs: number; entries: KeybindEntry[] }
  | { ok: false; error: string };

export async function listKeybindings(endpoint: IpcEndpoint): Promise<ListKeybindingsResult> {
  try {
    const res = await ipcFetch(endpoint, ipcUrl(endpoint, "/keybindings"), ipcFetchInit(endpoint));
    const body = (await res.json().catch(() => null)) as {
      prefix?: unknown;
      repeatTimeoutMs?: unknown;
      entries?: unknown;
      error?: unknown;
    } | null;
    if (res.ok && Array.isArray(body?.entries)) {
      return {
        ok: true,
        prefix: typeof body.prefix === "string" ? body.prefix : null,
        repeatTimeoutMs: typeof body.repeatTimeoutMs === "number" ? body.repeatTimeoutMs : 0,
        entries: body.entries as KeybindEntry[],
      };
    }
    const error = typeof body?.error === "string" ? body.error : `unexpected status ${res.status}`;
    return { ok: false, error };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

// 設定値サマリの型はpackages/core/config-summary.tsと合わせる（CLIパッケージからアプリ本体の
// ソースはimportできないため、ipcSocketPathと同じく意図的な重複）
export interface ConfigSummaryEntry {
  /** 設定ファイルでのフィールド名（セクション名は含めない） */
  key: string;
  value: string;
  /** 値だけでは分からない補足（フォールバック先・ズーム量など） */
  note?: string;
  /** 色として見せられる値。CLIでは使わないがwebviewの設定モーダルがスウォッチに使う */
  swatches?: string[];
}

export interface ConfigSummarySection {
  /** 設定ファイルのトップレベルキー名 */
  name: string;
  entries: ConfigSummaryEntry[];
}

/** warnはその項目だけ既定値へ落ちた状態、errorはセクション単位で効いていない状態 */
export interface ConfigDiagnostic {
  level: "warn" | "error";
  /** 設定ファイル上の位置（`appearance.fontSize`・`customViews[1].path`） */
  scope: string;
  message: string;
}

export type ShowConfigResult =
  | {
      ok: true;
      configFile: string;
      configFileLoaded: boolean;
      /** 直近の読み込みが失敗した理由。成功・ファイル不在ならnull */
      loadError: string | null;
      diagnostics: ConfigDiagnostic[];
      sections: ConfigSummarySection[];
    }
  | { ok: false; error: string };

export async function showConfig(endpoint: IpcEndpoint): Promise<ShowConfigResult> {
  try {
    const res = await ipcFetch(endpoint, ipcUrl(endpoint, "/config"), ipcFetchInit(endpoint));
    const body = (await res.json().catch(() => null)) as {
      configFile?: unknown;
      configFileLoaded?: unknown;
      loadError?: unknown;
      diagnostics?: unknown;
      sections?: unknown;
      error?: unknown;
    } | null;
    if (res.ok && Array.isArray(body?.sections)) {
      return {
        ok: true,
        configFile: typeof body.configFile === "string" ? body.configFile : "",
        configFileLoaded: body.configFileLoaded === true,
        loadError: typeof body.loadError === "string" ? body.loadError : null,
        diagnostics: Array.isArray(body.diagnostics)
          ? (body.diagnostics as ConfigDiagnostic[])
          : [],
        sections: body.sections as ConfigSummarySection[],
      };
    }
    const error = typeof body?.error === "string" ? body.error : `unexpected status ${res.status}`;
    return { ok: false, error };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

export interface LayoutSummary {
  name: string;
  description?: string;
  /**
   * プロジェクトローカル（<projectRoot>/.niwaterm/config.ts）由来ならその解決元、
   * グローバル設定・ビルトイン由来ならnull
   */
  projectRoot: string | null;
  /** 設定ファイルに定義が無くても使えるビルトインのプリセット */
  builtin?: boolean;
}

export type ListLayoutsResult =
  | { ok: true; layouts: LayoutSummary[] }
  | { ok: false; error: string };

/**
 * cwdを渡すと、そこから解決できるプロジェクトローカルのプリセットも併せて一覧する。
 * 同名はプロジェクト側だけが返る（実際にapplyされる方に揃えるため）
 */
export async function listLayouts(endpoint: IpcEndpoint, cwd?: string): Promise<ListLayoutsResult> {
  try {
    const query =
      cwd === undefined ? "" : `?cwd=${encodeURIComponent(toAppAccessiblePath(endpoint, cwd))}`;
    const res = await ipcFetch(
      endpoint,
      ipcUrl(endpoint, `/layouts${query}`),
      ipcFetchInit(endpoint),
    );
    const body = (await res.json().catch(() => null)) as {
      layouts?: unknown;
      error?: unknown;
    } | null;
    if (res.ok && Array.isArray(body?.layouts)) {
      return { ok: true, layouts: body.layouts as LayoutSummary[] };
    }
    const error = typeof body?.error === "string" ? body.error : `unexpected status ${res.status}`;
    return { ok: false, error };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

export type ApplyLayoutTarget = "new-board" | "replace";

/**
 * プロジェクトローカル由来のプリセットを起動時レイアウトへ紐づけようとしたが、まだtrustされていない。
 * CLIはこの内容でtrust promptを出し、同意が得られたらtrust: trueを付けて再送する
 */
export interface LayoutTrustRequest {
  projectRoot: string;
  preset: string;
}

export type ApplyLayoutResult =
  | { ok: true; boardId: string; projectRoot?: string }
  | { ok: false; needsTrust: LayoutTrustRequest; error: string }
  | { ok: false; error: string };

export interface ApplyLayoutOptions {
  target: ApplyLayoutTarget;
  cwd?: string;
  workspaceId?: string;
  boardId?: string;
  /** trueなら次回起動時もこのプリセットでBoardを組み直す */
  startup?: boolean;
  /** trust promptに同意済み。プロジェクトローカル由来プリセット×startup時のみ必要 */
  trust?: boolean;
  /**
   * タブのcwdの基準。cwd（プリセットの解決に使う）とは別に指定でき、プリセットの解決元より優先される。
   * ワークツリーのBoardのように「プリセットを引く場所」と「開く場所」が違う場合に使う
   */
  tabCwd?: string;
}

export function applyLayout(
  endpoint: IpcEndpoint,
  name: string,
  opts: ApplyLayoutOptions,
): Promise<ApplyLayoutResult> {
  const body: {
    name: string;
    target: ApplyLayoutTarget;
    cwd?: string;
    workspaceId?: string;
    boardId?: string;
    startup?: boolean;
    trust?: boolean;
    tabCwd?: string;
  } = { name, target: opts.target };
  if (opts.cwd !== undefined) body.cwd = toAppAccessiblePath(endpoint, opts.cwd);
  if (opts.workspaceId !== undefined) body.workspaceId = opts.workspaceId;
  if (opts.boardId !== undefined) body.boardId = opts.boardId;
  if (opts.startup !== undefined) body.startup = opts.startup;
  if (opts.trust !== undefined) body.trust = opts.trust;
  if (opts.tabCwd !== undefined) body.tabCwd = toAppAccessiblePath(endpoint, opts.tabCwd);
  return postJson<ApplyLayoutResult>(endpoint, "/apply-layout", body);
}

/** 起動時にBoardをどう組み直すか */
export type BoardStartupMode = "layout" | "restore" | "clear";

export type BoardStartupResult =
  | {
      ok: true;
      boardId: string;
      startup: {
        preset: string;
        restoreMode: "layout" | "restore";
        /** プロジェクトローカル由来ならその解決元 */
        projectRoot?: string;
      } | null;
    }
  | { ok: false; needsTrust: LayoutTrustRequest; error: string }
  | { ok: false; error: string };

export interface SetBoardStartupOptions {
  boardId?: string;
  preset?: string;
  /** presetを明示指定したときの解決元を決めるCLIのcwd */
  cwd?: string;
  /** trust promptに同意済み */
  trust?: boolean;
}

export function setBoardStartup(
  endpoint: IpcEndpoint,
  mode: BoardStartupMode,
  opts: SetBoardStartupOptions = {},
): Promise<BoardStartupResult> {
  const body: {
    mode: BoardStartupMode;
    boardId?: string;
    preset?: string;
    cwd?: string;
    trust?: boolean;
  } = { mode };
  if (opts.boardId !== undefined) body.boardId = opts.boardId;
  if (opts.preset !== undefined) body.preset = opts.preset;
  if (opts.cwd !== undefined) body.cwd = toAppAccessiblePath(endpoint, opts.cwd);
  if (opts.trust !== undefined) body.trust = opts.trust;
  return postJson<BoardStartupResult>(endpoint, "/board-startup", body);
}

/** `board worktree`のサブコマンド。showは読むだけで紐づけを変えない */
export type BoardWorktreeMode = "set" | "clear" | "show";

export type BoardWorktreeResult =
  | { ok: true; boardId: string; worktreePath: string | null; missing: boolean }
  | { ok: false; error: string };

/**
 * Boardに紐づくワークツリーの設定・解除・参照。boardId省略時はアクティブBoardが対象。
 * pathはmode: "set"のみ必須で、相対パスは呼び出し側で解決してから渡すこと
 */
export function setBoardWorktree(
  endpoint: IpcEndpoint,
  mode: BoardWorktreeMode,
  opts: { boardId?: string; path?: string } = {},
): Promise<BoardWorktreeResult> {
  const body: { mode: BoardWorktreeMode; boardId?: string; path?: string } = { mode };
  if (opts.boardId !== undefined) body.boardId = opts.boardId;
  if (opts.path !== undefined) body.path = toAppAccessiblePath(endpoint, opts.path);
  return postJson<BoardWorktreeResult>(endpoint, "/board-worktree", body);
}

export type BoardPhaseMode = "set" | "clear" | "show";

export type BoardPhaseResult =
  | { ok: true; boardId: string; phase: string | null }
  | { ok: false; error: string };

/**
 * Boardに付ける作業フェーズの設定・解除・参照。boardId省略時はアクティブBoardが対象。
 * phaseはmode: "set"のみ必須で、設定のboard.phasesのidでも任意の文字列でもよい
 */
export function setBoardPhase(
  endpoint: IpcEndpoint,
  mode: BoardPhaseMode,
  opts: { boardId?: string; phase?: string } = {},
): Promise<BoardPhaseResult> {
  const body: { mode: BoardPhaseMode; boardId?: string; phase?: string } = { mode };
  if (opts.boardId !== undefined) body.boardId = opts.boardId;
  if (opts.phase !== undefined) body.phase = opts.phase;
  return postJson<BoardPhaseResult>(endpoint, "/board-phase", body);
}

export type BoardResumeMode = "set" | "clear" | "show";

export type BoardResumeResult =
  | { ok: true; boardId: string; resume: boolean | null }
  | { ok: false; error: string };

/**
 * 実行中だったコマンドを起動時に再実行するかの、Boardごとの手動の切り替え。boardId省略時はアクティブBoard。
 * resumeはmode: "set"のみ必須。結果のresumeがnullなら手動の切り替えは無く、設定に従う
 */
export function setBoardResume(
  endpoint: IpcEndpoint,
  mode: BoardResumeMode,
  opts: { boardId?: string; resume?: boolean } = {},
): Promise<BoardResumeResult> {
  const body: { mode: BoardResumeMode; boardId?: string; resume?: boolean } = { mode };
  if (opts.boardId !== undefined) body.boardId = opts.boardId;
  if (opts.resume !== undefined) body.resume = opts.resume;
  return postJson<BoardResumeResult>(endpoint, "/board-resume", body);
}

export type OpenPopupResult =
  | { ok: true; tabId: TabId; stdout?: string }
  | { ok: false; error: string };

/**
 * アクティブなワークスペースにポップアップを開く（tmuxのpopup/floating相当）。
 * commandを指定すると、シェルの代わりにそのコマンドを実行し、終了すると自動的にポップアップも閉じる（ワンショット実行）。
 * wait:trueの場合、ポップアップが閉じる（コマンド終了・手動close・昇格いずれも）までレスポンスを待つ。
 * captureStdout:trueの場合、commandの標準出力をキャプチャしてレスポンスのstdoutで返す（waitは暗黙にtrueとなる）
 */
export function openPopup(
  endpoint: IpcEndpoint,
  cwd?: string,
  command?: string,
  width?: number,
  height?: number,
  wait?: boolean,
  captureStdout?: boolean,
): Promise<OpenPopupResult> {
  const body: {
    cwd?: string;
    command?: string;
    width?: number;
    height?: number;
    wait?: boolean;
    captureStdout?: boolean;
  } = {};
  if (cwd !== undefined) body.cwd = toAppAccessiblePath(endpoint, cwd);
  if (command !== undefined) body.command = command;
  if (width !== undefined) body.width = width;
  if (height !== undefined) body.height = height;
  if (wait !== undefined) body.wait = wait;
  if (captureStdout !== undefined) body.captureStdout = captureStdout;
  // captureStdoutはサーバー側でwaitを暗黙に有効にするため、どちらか一方でも待機扱いにする
  if (wait || captureStdout) return waitPostJson(endpoint, "/popup", body);
  return postJson(endpoint, "/popup", body);
}

export type ClosePopupResult = { ok: true } | { ok: false; error: string };

/** 開いているポップアップを閉じる */
export function closePopup(endpoint: IpcEndpoint): Promise<ClosePopupResult> {
  return postJson(endpoint, "/close-popup", {});
}

export type TogglePopupResult = { ok: true; visible: boolean } | { ok: false; error: string };

/** ポップアップの表示/非表示を切り替える（PTYは維持したまま）。開いていない場合は失敗する */
export function togglePopupVisibility(endpoint: IpcEndpoint): Promise<TogglePopupResult> {
  return postJson(endpoint, "/toggle-popup", {});
}

export type FontSizeAction = "increase" | "decrease" | "reset";

export type AdjustFontSizeResult = { ok: true; fontSize: number } | { ok: false; error: string };

/** ターミナルのフォントサイズを拡大・縮小・リセットする。configファイルのappearance.fontSizeは変更しない実行時ズーム */
export function adjustFontSize(
  endpoint: IpcEndpoint,
  action: FontSizeAction,
): Promise<AdjustFontSizeResult> {
  return postJson(endpoint, "/font-size", { action });
}

export type SwitchSidebarViewResult = { ok: true; viewId: string } | { ok: false; error: string };

/** サイドバーに出すビューを切り替える。viewIdはcustomViewのidか、ワークスペース一覧の`workspaces` */
export function switchSidebarView(
  endpoint: IpcEndpoint,
  viewId: string,
): Promise<SwitchSidebarViewResult> {
  return postJson(endpoint, "/sidebar-view", { viewId });
}

export type RefreshStatusBarResult = { ok: true } | { ok: false; error: string };

/** ステータスバーの部品を全ウィンドウで評価し直す。itemId省略で全部品 */
export function refreshStatusBar(
  endpoint: IpcEndpoint,
  itemId: string | undefined,
): Promise<RefreshStatusBarResult> {
  return postJson(endpoint, "/status-bar/refresh", { itemId });
}

export type ToggleStatusBarResult = { ok: true; visible: boolean } | { ok: false; error: string };

/** ステータスバーの表示を切り替える（全ウィンドウ共通）。visible省略で今の逆へ */
export function toggleStatusBar(
  endpoint: IpcEndpoint,
  visible: boolean | undefined,
): Promise<ToggleStatusBarResult> {
  return postJson(endpoint, "/status-bar/toggle", { visible });
}

export type PromotePopupResult =
  | { ok: true; tileId: TileId; tabId: TabId }
  | { ok: false; error: string };

/** 開いているポップアップの中身を、フォーカス中タイルへ通常タブとして編入する（ADR 0005） */
export function promotePopup(endpoint: IpcEndpoint): Promise<PromotePopupResult> {
  return postJson(endpoint, "/promote-popup", {});
}

export type SwitchTabResult = { ok: true } | { ok: false; error: string };

export function switchTab(
  endpoint: IpcEndpoint,
  tileId: TileId,
  tabId: TabId,
): Promise<SwitchTabResult> {
  return postJson(endpoint, "/switch-tab", { tileId, tabId });
}

export type TabCycleDirection = "next" | "prev";

export type CycleTabResult = { ok: true } | { ok: false; error: string };

/** 指定タイル内でアクティブタブを1つ次/前へ巡回移動する（端は反対側へ回り込む） */
export function cycleTab(
  endpoint: IpcEndpoint,
  tileId: TileId,
  direction: TabCycleDirection,
): Promise<CycleTabResult> {
  return postJson(endpoint, "/cycle-tab", { tileId, direction });
}

export type CloseTabResult = { ok: true } | { ok: false; error: string };

export function closeTab(
  endpoint: IpcEndpoint,
  tileId: TileId,
  tabId: TabId,
): Promise<CloseTabResult> {
  return postJson(endpoint, "/close-tab", { tileId, tabId });
}

export type RespawnTabResult = { ok: true } | { ok: false; error: string };

/** 指定タブのプロセスを強制終了し、同じtabIdのまま再起動する（tmux respawn-pane -k相当） */
export function respawnTab(
  endpoint: IpcEndpoint,
  tabId: TabId,
  shellProfileId?: string,
  cwd?: string,
  command?: string,
): Promise<RespawnTabResult> {
  const body: { tabId: TabId; shellProfileId?: string; cwd?: string; command?: string } = {
    tabId,
  };
  if (shellProfileId !== undefined) body.shellProfileId = shellProfileId;
  if (cwd !== undefined) body.cwd = toAppAccessiblePath(endpoint, cwd);
  if (command !== undefined) body.command = command;
  return postJson(endpoint, "/respawn-tab", body);
}

export type FocusTileResult = { ok: true } | { ok: false; error: string };

export function focusTile(endpoint: IpcEndpoint, tileId: TileId): Promise<FocusTileResult> {
  return postJson(endpoint, "/focus-tile", { tileId });
}

export type FocusDirection = "up" | "down" | "left" | "right";

export type FocusDirectionResult = { ok: true } | { ok: false; error: string };

export function focusDirection(
  endpoint: IpcEndpoint,
  direction: FocusDirection,
): Promise<FocusDirectionResult> {
  return postJson(endpoint, "/focus-direction", { direction });
}

export type SetTabAutoZoomResult = { ok: true } | { ok: false; error: string };

/** フォーカスしている間だけタイルをズームするかを切り替える（tab auto-zoom set/clear・tab new --auto-zoom） */
export function setTabAutoZoom(
  endpoint: IpcEndpoint,
  tabId: TabId,
  enabled: boolean,
): Promise<SetTabAutoZoomResult> {
  return postJson(endpoint, "/tab-auto-zoom", { tabId, enabled });
}

export type ZoomTileResult = { ok: true; zoomed: boolean } | { ok: false; error: string };

/** 指定タイルの一時的なズーム表示を切り替える（tmuxのresize-pane -Z相当） */
export function zoomTile(endpoint: IpcEndpoint, tileId: TileId): Promise<ZoomTileResult> {
  return postJson(endpoint, "/zoom-tile", { tileId });
}

export type ResizeTileResult = { ok: true } | { ok: false; error: string };

/** 指定タイルを指定方向へ拡大する（tmuxのresize-pane相当）。amount省略時は既定の1ステップ分 */
export function resizeTile(
  endpoint: IpcEndpoint,
  tileId: TileId,
  direction: FocusDirection,
  amount?: number,
): Promise<ResizeTileResult> {
  const body: { tileId: TileId; direction: FocusDirection; amount?: number } = {
    tileId,
    direction,
  };
  if (amount !== undefined) body.amount = amount;
  return postJson(endpoint, "/resize-tile", body);
}

export type CaptureTabResult = { ok: true; text: string } | { ok: false; error: string };

/**
 * タブの画面内容をテキストで取る。linesを省くと見えている範囲だけ、数値なら末尾からその行数、
 * "all"ならスクロールバックの先頭から
 */
export async function captureTab(
  endpoint: IpcEndpoint,
  tabId: TabId,
  lines?: number | "all",
): Promise<CaptureTabResult> {
  const query = new URLSearchParams({ tabId });
  if (lines !== undefined) query.set("lines", String(lines));
  try {
    const res = await ipcFetch(
      endpoint,
      ipcUrl(endpoint, `/capture-tab?${query.toString()}`),
      ipcFetchInit(endpoint),
    );
    const body = (await res.json().catch(() => null)) as { text?: unknown; error?: unknown } | null;
    if (res.ok && typeof body?.text === "string") return { ok: true, text: body.text };
    const error = typeof body?.error === "string" ? body.error : `unexpected status ${res.status}`;
    return { ok: false, error };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

export type BrowserNavigateResult = { ok: true } | { ok: false; error: string };

/** ブラウザタブのURLを遷移する（Playwrightのpage.goto()相当） */
export function browserNavigate(
  endpoint: IpcEndpoint,
  tabId: TabId,
  url: string,
): Promise<BrowserNavigateResult> {
  return postJson(endpoint, "/browser-navigate", { tabId, url });
}

export type BrowserReloadResult = { ok: true } | { ok: false; error: string };

/** ブラウザタブを再読み込みする。`hard`ならキャッシュを使わずに読み直す（スーパーリロード） */
export function browserReload(
  endpoint: IpcEndpoint,
  tabId: TabId,
  hard: boolean,
): Promise<BrowserReloadResult> {
  return postJson(endpoint, "/browser-reload", { tabId, hard });
}

export type BrowserGetTextResult = { ok: true; text: string } | { ok: false; error: string };

/** ブラウザタブの表示内容をプレーンテキストで取得する */
export async function browserGetText(
  endpoint: IpcEndpoint,
  tabId: TabId,
): Promise<BrowserGetTextResult> {
  try {
    const res = await ipcFetch(
      endpoint,
      ipcUrl(endpoint, `/browser-get-text?tabId=${encodeURIComponent(tabId)}`),
      ipcFetchInit(endpoint),
    );
    const body = (await res.json().catch(() => null)) as { text?: unknown; error?: unknown } | null;
    if (res.ok && typeof body?.text === "string") return { ok: true, text: body.text };
    const error = typeof body?.error === "string" ? body.error : `unexpected status ${res.status}`;
    return { ok: false, error };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

export type BrowserGetHtmlResult = { ok: true; html: string } | { ok: false; error: string };

/** ブラウザタブのHTMLを取得する */
export async function browserGetHtml(
  endpoint: IpcEndpoint,
  tabId: TabId,
): Promise<BrowserGetHtmlResult> {
  try {
    const res = await ipcFetch(
      endpoint,
      ipcUrl(endpoint, `/browser-get-html?tabId=${encodeURIComponent(tabId)}`),
      ipcFetchInit(endpoint),
    );
    const body = (await res.json().catch(() => null)) as { html?: unknown; error?: unknown } | null;
    if (res.ok && typeof body?.html === "string") return { ok: true, html: body.html };
    const error = typeof body?.error === "string" ? body.error : `unexpected status ${res.status}`;
    return { ok: false, error };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

export type BrowserScreenshotResult =
  | { ok: true; data: Uint8Array }
  // captureUrl: アプリに撮る手段が無い（nsh版）。CLIがこのURLを開き直して撮る
  | { ok: false; error: string; captureUrl?: string };

/**
 * ブラウザタブの現在URLをheadless WebViewで別途開き直してスクリーンショット(PNG)を取得する。
 * 表示中タブとは別インスタンスのため「今見えている状態そのもの」ではなく
 * 「同じURLを新規に開いた場合の見た目」になる点に注意
 */
export async function browserScreenshot(
  endpoint: IpcEndpoint,
  tabId: TabId,
): Promise<BrowserScreenshotResult> {
  try {
    const res = await ipcFetch(
      endpoint,
      ipcUrl(endpoint, `/browser-screenshot?tabId=${encodeURIComponent(tabId)}`),
      ipcFetchInit(endpoint),
    );
    if (res.ok) {
      const data = new Uint8Array(await res.arrayBuffer());
      return { ok: true, data };
    }
    const body = (await res.json().catch(() => null)) as {
      error?: unknown;
      captureUrl?: unknown;
    } | null;
    const error = typeof body?.error === "string" ? body.error : `unexpected status ${res.status}`;
    if (typeof body?.captureUrl === "string")
      return { ok: false, error, captureUrl: body.captureUrl };
    return { ok: false, error };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

export type ShowTabResult =
  | { ok: true; workspaceId: string; tileId: TileId }
  | { ok: false; error: string };

/**
 * tabIdだけを指定して、所属ワークスペースへの切替・タイルフォーカス・タブアクティブ化・
 * ウィンドウ前面化をまとめて行う。AIがヘッドレスで操作したタブを人間が任意に目視確認するための
 * コマンド（switch-tab/focus-tileと違いワークスペース跨ぎ・ウィンドウ前面化まで面倒を見る）
 */
export function showTab(endpoint: IpcEndpoint, tabId: TabId): Promise<ShowTabResult> {
  return postJson(endpoint, "/show-tab", { tabId });
}

export type SetTabVarResult = { ok: true } | { ok: false; error: string };

export function setTabVar(
  endpoint: IpcEndpoint,
  tabId: TabId,
  key: string,
  value: string,
): Promise<SetTabVarResult> {
  return postJson(endpoint, "/set-var", { tabId, key, value });
}

export type GetTabVarResult = { ok: true; value: string } | { ok: false; error: string };

export async function getTabVar(
  endpoint: IpcEndpoint,
  tabId: TabId,
  key: string,
): Promise<GetTabVarResult> {
  try {
    const res = await ipcFetch(
      endpoint,
      ipcUrl(
        endpoint,
        `/get-var?tabId=${encodeURIComponent(tabId)}&key=${encodeURIComponent(key)}`,
      ),
      ipcFetchInit(endpoint),
    );
    const body = (await res.json().catch(() => null)) as {
      value?: unknown;
      error?: unknown;
    } | null;
    if (res.ok && typeof body?.value === "string") return { ok: true, value: body.value };
    const error = typeof body?.error === "string" ? body.error : `unexpected status ${res.status}`;
    return { ok: false, error };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

export interface TabInfoItem {
  id: string;
  /** 未設定はnull。Boardは自動名へフォールバックした値 */
  name: string | null;
}

/** タブの所在とそれぞれの名前。packages/core/tab-info.tsのTabInfoと揃えること */
export interface TabInfo {
  workspace: TabInfoItem;
  /** Boardが1つも無いワークスペースのポップアップではnull */
  board: TabInfoItem | null;
  /** ポップアップのタブはnull */
  tile: TabInfoItem | null;
  tab: TabInfoItem;
}

export type GetTabInfoResult = { ok: true; info: TabInfo } | { ok: false; error: string };

export async function getTabInfo(endpoint: IpcEndpoint, tabId: TabId): Promise<GetTabInfoResult> {
  try {
    const res = await ipcFetch(
      endpoint,
      ipcUrl(endpoint, `/tab-info?tabId=${encodeURIComponent(tabId)}`),
      ipcFetchInit(endpoint),
    );
    const body = (await res.json().catch(() => null)) as
      | (Partial<TabInfo> & { error?: unknown })
      | null;
    if (
      res.ok &&
      body?.workspace &&
      body.tab &&
      body.board !== undefined &&
      body.tile !== undefined
    ) {
      return {
        ok: true,
        info: { workspace: body.workspace, board: body.board, tile: body.tile, tab: body.tab },
      };
    }
    const error = typeof body?.error === "string" ? body.error : `unexpected status ${res.status}`;
    return { ok: false, error };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

export type ListTabVarsResult =
  | { ok: true; vars: Record<string, string> }
  | { ok: false; error: string };

export async function listTabVars(endpoint: IpcEndpoint, tabId: TabId): Promise<ListTabVarsResult> {
  try {
    const res = await ipcFetch(
      endpoint,
      ipcUrl(endpoint, `/list-vars?tabId=${encodeURIComponent(tabId)}`),
      ipcFetchInit(endpoint),
    );
    const body = (await res.json().catch(() => null)) as { vars?: unknown; error?: unknown } | null;
    if (res.ok && body?.vars && typeof body.vars === "object") {
      return { ok: true, vars: body.vars as Record<string, string> };
    }
    const error = typeof body?.error === "string" ? body.error : `unexpected status ${res.status}`;
    return { ok: false, error };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

/** ホバーボタン（設定のhoverButtons）1件と、そのタブで今並ぶ項目 */
export interface HoverButtonEntry {
  id: string;
  position: string;
  items: { id: string; label: string; html: string; tooltip: string }[];
}

export type ListHoverButtonsResult =
  | { ok: true; buttons: HoverButtonEntry[] }
  | { ok: false; error: string };

export async function listHoverButtons(
  endpoint: IpcEndpoint,
  tabId: TabId,
): Promise<ListHoverButtonsResult> {
  try {
    const res = await ipcFetch(
      endpoint,
      ipcUrl(endpoint, `/list-hover-buttons?tabId=${encodeURIComponent(tabId)}`),
      ipcFetchInit(endpoint),
    );
    const body = (await res.json().catch(() => null)) as {
      buttons?: unknown;
      error?: unknown;
    } | null;
    if (res.ok && Array.isArray(body?.buttons)) {
      return { ok: true, buttons: body.buttons as HoverButtonEntry[] };
    }
    const error = typeof body?.error === "string" ? body.error : `unexpected status ${res.status}`;
    return { ok: false, error };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

export type RevealHoverButtonResult = { ok: true } | { ok: false; error: string };

/** positionをnullにすると強制表示を解除する */
export async function revealHoverButton(
  endpoint: IpcEndpoint,
  tabId: TabId,
  position: string | null,
): Promise<RevealHoverButtonResult> {
  return postJson<{ ok: true }>(endpoint, "/reveal-hover-button", { tabId, position });
}

export type FindTabsByVarResult = { ok: true; tabIds: TabId[] } | { ok: false; error: string };

/**
 * 検索スコープの指定。`boardId`があればそのBoard、無ければ`scopeTabId`の所属Board、
 * どちらも無ければniwaterm側がアクティブBoardを使う
 */
export type FindTabsByVarScope = { boardId?: BoardId; scopeTabId?: TabId };

export async function findTabsByVar(
  endpoint: IpcEndpoint,
  key: string,
  value: string,
  scope: FindTabsByVarScope = {},
): Promise<FindTabsByVarResult> {
  try {
    const query = new URLSearchParams({ key, value });
    if (scope.boardId) query.set("boardId", scope.boardId);
    else if (scope.scopeTabId) query.set("scopeTabId", scope.scopeTabId);
    const res = await ipcFetch(
      endpoint,
      ipcUrl(endpoint, `/find-vars?${query.toString()}`),
      ipcFetchInit(endpoint),
    );
    const body = (await res.json().catch(() => null)) as {
      tabIds?: unknown;
      error?: unknown;
    } | null;
    if (res.ok && Array.isArray(body?.tabIds)) {
      return { ok: true, tabIds: body.tabIds as TabId[] };
    }
    const error = typeof body?.error === "string" ? body.error : `unexpected status ${res.status}`;
    return { ok: false, error };
  } catch (err) {
    return { ok: false, error: describeError(endpoint, err) };
  }
}

export type SendNotificationResult = { ok: true } | { ok: false; error: string };

export function sendNotification(
  endpoint: IpcEndpoint,
  title: string,
  body?: string,
  subtitle?: string,
  silent?: boolean,
  tabId?: string,
): Promise<SendNotificationResult> {
  return postJson(endpoint, "/notify", { title, body, subtitle, silent, tabId });
}
