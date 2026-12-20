// テストごとに隔離したniwatermインスタンスを起動・停止する。
// 状態（IPCソケット・workspaces.json）はNIWATERM_STATE_DIR、設定はNIWATERM_CONFIG_DIRで
// 使い捨てのディレクトリへ向けるため、常用中のインスタンス（daily・手元のwip）とは何も共有しない。

import { chmodSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNiwa, type Niwa } from "./niwa";
import { resolveCli, resolveLauncher, testShellCommand } from "./target";
import { waitFor } from "./wait";

/** 設定ファイルへ書くオブジェクト。JSONで表せない値（関数）は`js()`で埋め込む */
export type TestConfig = Record<string, unknown>;

const RAW_JS = "__niwaE2eRawJs";

/**
 * 設定ファイルへJavaScriptの式をそのまま埋め込む（`keybindings`の関数など）。
 * 式は設定ファイルの中で評価されるので、テスト側の変数は文字列として埋め込んでおく
 */
export function js(source: string): unknown {
  return { [RAW_JS]: source };
}

export interface LaunchOptions {
  /**
   * 既定の設定（シェルの固定）へ重ねる設定。設定から参照するファイル（シェルの起動スクリプト等）を
   * 使い捨てディレクトリへ置きたいときは関数にする。引数はそのルートで、呼ぶ時点でconfig/・state/は
   * できている（前回の状態のファイルを先に置いておくのにも使える）
   */
  config?: TestConfig | ((root: string) => TestConfig);
  /** 起動してIPCが応答するまでの上限 */
  startTimeoutMs?: number;
  /**
   * アプリへ渡す環境変数を足す。undefinedはその変数を消す。起動元のターミナルから
   * 引き継がれうる変数（TMUX等）がタブへ漏れないことを確かめるのに使う
   */
  env?: Record<string, string | undefined>;
  /**
   * タブのシェルから`niwa`コマンドを使えるようにする（PATHの先頭へラッパーを置く）。
   * シェル統合やタブ内からのCLI呼び出し（`--tab`省略時の対象）を確かめるのに使う
   */
  cliOnPath?: boolean;
  /**
   * 設定ファイルの先頭に置く文。`@niwaterm/config`のヘルパー（`claudePromptJump`など）を
   * `js()`の式から使うときに`import`を書く
   */
  prelude?: string;
}

export interface TestApp {
  readonly niwa: Niwa;
  /** 使い捨てディレクトリのルート。app.log（アプリの標準出力・標準エラー）もここに置く */
  readonly root: string;
  readonly configDir: string;
  readonly stateDir: string;
  /** 起動中のアプリのPID（restart()で変わる）。OSのウィンドウを探すのに使う */
  readonly pid: number;
  /** 設定ファイルを書き換える（ホットリロードの確認用） */
  writeConfig(config: TestConfig): void;
  /**
   * 同じ設定・状態ディレクトリのまま、プロセスを止めて起動し直す（前回の状態の復元の確認用）。
   * 止め方は強制終了なので、終了時の保存は走らない。保存済みの内容は先に確かめておく
   */
  restart(): Promise<void>;
  /** プロセスを強制終了する。使い捨てディレクトリは残るので、restart()で起動し直せる */
  kill(): Promise<void>;
  stop(): Promise<void>;
}

/**
 * 起動元の環境から引き継ぐと、接続先や挙動が常用中のインスタンスへ寄ってしまう変数。
 * niwatermのタブ内からテストを流したときに付いてくる
 */
function isolatedEnv(extra: Record<string, string | undefined>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key.startsWith("NIWATERM_")) continue;
    if (key === "TMUX" || key === "TMUX_PANE") continue;
    env[key] = value;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function configSource(config: TestConfig, prelude = ""): string {
  const merged = {
    ...config,
    shell: { default: testShellCommand(), ...(config["shell"] as object) },
  };
  const raws: string[] = [];
  const json = JSON.stringify(
    merged,
    (_key, value: unknown) => {
      if (value && typeof value === "object" && RAW_JS in value) {
        raws.push((value as Record<string, string>)[RAW_JS]!);
        return `${RAW_JS}:${raws.length - 1}`;
      }
      return value;
    },
    2,
  );
  const source = json.replace(
    new RegExp(`"${RAW_JS}:(\\d+)"`, "g"),
    (_match, index: string) => raws[Number(index)]!,
  );
  return `${prelude ? `${prelude}\n\n` : ""}export default ${source};\n`;
}

export async function launchApp(options: LaunchOptions = {}): Promise<TestApp> {
  const launcher = resolveLauncher();
  const root = mkdtempSync(join(tmpdir(), "niwa-e2e-"));
  const configDir = join(root, "config");
  const stateDir = join(root, "state");
  mkdirSync(configDir);
  mkdirSync(stateDir);
  const writeConfig = (config: TestConfig) => {
    writeFileSync(join(configDir, "niwaterm.config.ts"), configSource(config, options.prelude));
  };
  writeConfig(typeof options.config === "function" ? options.config(root) : (options.config ?? {}));

  // CLIはGUIを通さず、GUIが状態ディレクトリで起動したサーバーへ直接繋ぐ
  const socket = join(stateDir, "server.sock");
  const niwa = createNiwa(socket, configDir);
  const startTimeoutMs = options.startTimeoutMs ?? 60_000;
  const env = { ...options.env };
  if (options.cliOnPath) Object.assign(env, pathWithCli(join(root, "bin")));
  let proc = spawnApp(launcher, root, env);

  const kill = async () => {
    // 終了済みのPIDはOSが別のプロセスへ割り当て直すため、もう一度止めに行くと無関係なプロセスを巻き込む
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    await killTree(proc.pid);
    await proc.exited;
  };

  const app: TestApp = {
    niwa,
    root,
    configDir,
    stateDir,
    get pid() {
      return proc.pid;
    },
    writeConfig,
    kill,
    restart: async () => {
      await kill();
      proc = spawnApp(launcher, root, env);
      await waitUntilReady(niwa, root, startTimeoutMs);
    },
    stop: async () => {
      await kill();
      if (process.env["NIWA_E2E_KEEP"]) return;
      // Windowsは終了直後もしばらくファイルを掴んでいることがあるため、消せなくても失敗にしない
      try {
        rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch {}
    },
  };

  try {
    await waitUntilReady(niwa, root, startTimeoutMs);
  } catch (err) {
    await app.stop();
    throw err;
  }
  return app;
}

/**
 * binDirへ`niwa`のラッパーを書き、それを先頭に足したPATHを返す。接続先はタブへ注入される
 * NIWATERM_SOCKETで決まるので、ラッパーはCLIを起動するだけでよい
 */
function pathWithCli(binDir: string): Record<string, string> {
  mkdirSync(binDir, { recursive: true });
  const cli = resolveCli();
  if (process.platform === "win32") {
    writeFileSync(join(binDir, "niwa.cmd"), `@${cli.map((part) => `"${part}"`).join(" ")} %*\r\n`);
  } else {
    const path = join(binDir, "niwa");
    writeFileSync(path, `#!/bin/sh\nexec ${cli.map((part) => `'${part}'`).join(" ")} "$@"\n`);
    chmodSync(path, 0o755);
  }
  // WindowsはPATHの名前が`Path`のことがあり、別名で足すと2つ並んでどちらが効くか定まらない
  const key = Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  const separator = process.platform === "win32" ? ";" : ":";
  return { [key]: `${binDir}${separator}${process.env[key] ?? ""}` };
}

function spawnApp(launcher: string, root: string, env: Record<string, string | undefined>) {
  // 再起動しても前回までのログを消さないよう追記で開く
  const log = openSync(join(root, "app.log"), "a");
  return Bun.spawn([launcher], {
    cwd: root,
    env: isolatedEnv({
      NIWATERM_STATE_DIR: join(root, "state"),
      NIWATERM_CONFIG_DIR: join(root, "config"),
      // macOSのbashが起動のたびにzshへの移行を促す文言を出し、画面の内容が揃わなくなるため
      BASH_SILENCE_DEPRECATION_WARNING: "1",
      ...env,
    }),
    stdout: log,
    stderr: log,
  });
}

async function waitUntilReady(niwa: Niwa, root: string, timeoutMs: number): Promise<void> {
  await waitFor(async () => (await niwa.run(["ping"])).code === 0, {
    timeoutMs,
    message: `niwatermが起動しませんでした（ログ: ${join(root, "app.log")}）`,
  });
  // pingはサーバーが答えるので、GUIが繋いで名乗る前から通る。GUIにしか答えられない呼び出しで待つ
  await waitFor(async () => (await niwa.run(["keybind", "list"])).code === 0, {
    timeoutMs,
    message: `GUIがサーバーに繋がりませんでした（ログ: ${join(root, "app.log")}）`,
  });
  // 起動直後の最初のタブはPTYの起動がwebviewのサイズ確定を待つため、captureできるまで待つ
  const tabId = await waitFor(
    async () => (await niwa.list()).workspaces[0]?.boards[0]?.tabs[0]?.id,
    { message: "最初のタブが作られませんでした" },
  );
  await waitFor(async () => (await niwa.run(["tab", "capture", "--tab", tabId])).code === 0, {
    message: "最初のタブの画面を取得できませんでした",
  });
}

/**
 * 起動したプロセスを子孫ごと止める。親を止めても子（bun本体・ConPTYの中継・シェル）は
 * 残るため。プロセス名やパスで探すと同じビルドで動いている常用インスタンスまで巻き込むので、
 * 自分が起動したPIDを起点にたどる
 */
async function killTree(pid: number): Promise<void> {
  if (process.platform === "win32") {
    const proc = Bun.spawn(["taskkill", "/PID", String(pid), "/T", "/F"], {
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    });
    await proc.exited;
    return;
  }
  const pids = [pid, ...(await descendants(pid))];
  for (const target of pids) {
    try {
      process.kill(target, "SIGKILL");
    } catch {}
  }
}

async function descendants(pid: number): Promise<number[]> {
  const proc = Bun.spawn(["pgrep", "-P", String(pid)], { stdout: "pipe", stderr: "ignore" });
  const text = await new Response(proc.stdout).text();
  await proc.exited;
  const children = text.split("\n").filter(Boolean).map(Number);
  const nested = await Promise.all(children.map((child) => descendants(child)));
  return [...children, ...nested.flat()];
}

/** workspaces.json（前回の状態）の保存が条件を満たすまで待つ。保存は変更から少し遅れて走る */
export async function waitForPersisted(
  app: TestApp,
  predicate: (text: string) => boolean,
): Promise<string> {
  const path = join(app.stateDir, "workspaces.json");
  return waitFor(
    async () => {
      const file = Bun.file(path);
      if (!(await file.exists())) return undefined;
      const text = await file.text();
      return predicate(text) ? text : undefined;
    },
    { message: `${path}へ期待した状態が保存されませんでした` },
  );
}
