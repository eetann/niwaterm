// `niwa` CLIを子プロセスで呼ぶ。アプリの内部（RPC・型）には触れず、CLIの入出力だけを契約にする。

import { resolveCli } from "./target";
import { waitFor, type WaitOptions } from "./wait";

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** `niwa list --json`のBoardの分割の木 */
export type LayoutNode =
  | { kind: "leaf"; id: string }
  | {
      kind: "split";
      id: string;
      orientation: "vertical" | "horizontal";
      ratio: number;
      first: LayoutNode;
      second: LayoutNode;
    };

/** `niwa list --json`の形のうち、テストで読む部分 */
export interface ListTree {
  workspaces: {
    id: string;
    name: string | null;
    active: boolean;
    boards: {
      id: string;
      name: string | null;
      active: boolean;
      autoName: string | null;
      phase: string | null;
      worktreePath: string | null;
      startup: { preset: string; restoreMode: string } | null;
      layout: LayoutNode;
      tiles: {
        id: string;
        focused: boolean;
        zoomed: boolean;
        activeTabId: string;
        tabIds: string[];
      }[];
      tabs: {
        id: string;
        tileId: string;
        kind: string;
        name: string | null;
        active: boolean;
        url: string | null;
        exited: boolean;
        autoZoom: boolean;
        vars: Record<string, string>;
      }[];
    }[];
  }[];
}

export interface Niwa {
  /** 終了コードを問わず結果を返す */
  run(args: string[]): Promise<CliResult>;
  /** 終了コードが0でなければ失敗にして、標準出力を返す */
  ok(args: string[]): Promise<string>;
  list(): Promise<ListTree>;
  capture(tabId: string): Promise<string>;
  /** タブへ1行打ち込んでEnterを送る */
  sendLine(tabId: string, line: string): Promise<void>;
  /** 画面の内容が条件を満たすまで`tab capture`をポーリングし、満たした時点の内容を返す */
  waitForCapture(
    tabId: string,
    predicate: RegExp | string | ((text: string) => boolean),
    options?: WaitOptions,
  ): Promise<string>;
  /**
   * コマンドを打ち込み、その出力の目印が画面に出るまで待つ。目印は打ち込んだ行と区別できるよう、
   * 打ち込む側では`""`で分断しておく（bash・PowerShellとも`a""b`を`ab`として出力する）
   */
  echoAndWait(tabId: string, marker: string): Promise<string>;
  /** 全ワークスペース・Boardからタブを探す。見つからなければundefined */
  findTab(
    tabId: string,
  ): Promise<ListTree["workspaces"][number]["boards"][number]["tabs"][number] | undefined>;
  /** タブ変数が設定されるまで待ち、その値を返す */
  waitForTabVar(tabId: string, key: string, options?: WaitOptions): Promise<string>;
}

/** 標準出力の`key: value`形式（`tab: tab-3`・`tile: tile-2, tab: tab-4`）から値を取り出す */
export function pickId(stdout: string, key: string): string {
  const match = new RegExp(`\\b${key}: ([^,\\s]+)`).exec(stdout);
  if (!match?.[1]) throw new Error(`出力から${key}を読み取れませんでした: ${stdout}`);
  return match[1];
}

export function createNiwa(socket: string, configDir: string): Niwa {
  const cli = resolveCli();
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    // 起動元がniwatermのタブ内だと、注入されたタブID・接続先が常用中のインスタンスを指している
    if (value !== undefined && !key.startsWith("NIWATERM_")) env[key] = value;
  }
  env["NIWATERM_SOCKET"] = socket;
  // CLI自身が設定を読むコマンド（worktreeのフック等）に、手元の設定ではなくテスト用の設定を読ませる
  env["NIWATERM_CONFIG_DIR"] = configDir;
  env["NO_COLOR"] = "1";

  const run = async (args: string[]): Promise<CliResult> => {
    const proc = Bun.spawn([...cli, ...args], {
      env,
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, stdout, stderr };
  };

  const ok = async (args: string[]): Promise<string> => {
    const result = await run(args);
    if (result.code !== 0) {
      throw new Error(
        `niwa ${args.join(" ")} が失敗しました（code ${result.code}）\n${result.stderr}${result.stdout}`,
      );
    }
    return result.stdout;
  };

  const capture = async (tabId: string) => ok(["tab", "capture", "--tab", tabId]);

  const sendLine = async (tabId: string, line: string) => {
    await ok(["tab", "send-keys", "--tab", tabId, "--", line, "Enter"]);
  };

  const waitForCapture: Niwa["waitForCapture"] = async (tabId, predicate, options = {}) => {
    const test =
      typeof predicate === "function"
        ? predicate
        : typeof predicate === "string"
          ? (text: string) => text.includes(predicate)
          : (text: string) => predicate.test(text);
    let last = "";
    try {
      return await waitFor(
        async () => {
          last = await capture(tabId);
          return test(last) ? last : undefined;
        },
        { message: `${tabId}の画面が条件を満たしませんでした`, ...options },
      );
    } catch (err) {
      throw new Error(`${(err as Error).message}\n--- 最後の画面 ---\n${last}`);
    }
  };

  const list = async () => JSON.parse(await ok(["list", "--json"])) as ListTree;
  const findTab: Niwa["findTab"] = async (tabId) => {
    const tree = await list();
    return tree.workspaces
      .flatMap((w) => w.boards)
      .flatMap((b) => b.tabs)
      .find((t) => t.id === tabId);
  };

  return {
    run,
    ok,
    list,
    findTab,
    waitForTabVar: (tabId, key, options = {}) =>
      waitFor(async () => (await findTab(tabId))?.vars[key], {
        message: `${tabId}のタブ変数${key}が設定されませんでした`,
        ...options,
      }),
    capture,
    sendLine,
    waitForCapture,
    echoAndWait: async (tabId, marker) => {
      const half = Math.ceil(marker.length / 2);
      await sendLine(tabId, `echo ${marker.slice(0, half)}""${marker.slice(half)}`);
      return waitForCapture(tabId, marker);
    },
  };
}
