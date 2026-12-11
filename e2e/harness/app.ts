// テストごとに隔離したniwatermインスタンスを起動・停止する。
// 状態（IPCソケット・workspaces.json）はNIWATERM_STATE_DIR、設定はNIWATERM_CONFIG_DIRで
// 使い捨てのディレクトリへ向けるため、常用中のインスタンス（daily・手元のwip）とは何も共有しない。

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNiwa, type Niwa } from "./niwa";
import { resolveLauncher, testShellCommand } from "./target";
import { waitFor } from "./wait";

/** 設定ファイルへ書くオブジェクト。JSONで表せる範囲だけを扱う */
export type TestConfig = Record<string, unknown>;

export interface LaunchOptions {
  /** 既定の設定（シェルの固定）へ重ねる設定 */
  config?: TestConfig;
  /** 起動してIPCが応答するまでの上限 */
  startTimeoutMs?: number;
}

export interface TestApp {
  readonly niwa: Niwa;
  /** 使い捨てディレクトリのルート。app.log（アプリの標準出力・標準エラー）もここに置く */
  readonly root: string;
  readonly configDir: string;
  readonly stateDir: string;
  /** 設定ファイルを書き換える（ホットリロードの確認用） */
  writeConfig(config: TestConfig): void;
  stop(): Promise<void>;
}

/**
 * 起動元の環境から引き継ぐと、接続先や挙動が常用中のインスタンスへ寄ってしまう変数。
 * niwatermのタブ内からテストを流したときに付いてくる
 */
function isolatedEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key.startsWith("NIWATERM_")) continue;
    if (key === "TMUX" || key === "TMUX_PANE") continue;
    env[key] = value;
  }
  return { ...env, ...extra };
}

function configSource(config: TestConfig): string {
  const merged = {
    ...config,
    shell: { default: testShellCommand(), ...(config["shell"] as object) },
  };
  return `export default ${JSON.stringify(merged, null, 2)};\n`;
}

export async function launchApp(options: LaunchOptions = {}): Promise<TestApp> {
  const launcher = resolveLauncher();
  const root = mkdtempSync(join(tmpdir(), "niwa-e2e-"));
  const configDir = join(root, "config");
  const stateDir = join(root, "state");
  mkdirSync(configDir);
  mkdirSync(stateDir);
  const writeConfig = (config: TestConfig) => {
    writeFileSync(join(configDir, "niwaterm.config.ts"), configSource(config));
  };
  writeConfig(options.config ?? {});

  const socket = join(stateDir, "niwaterm.sock");
  const niwa = createNiwa(socket);
  const log = Bun.file(join(root, "app.log"));
  const proc = Bun.spawn([launcher], {
    cwd: root,
    env: isolatedEnv({
      NIWATERM_STATE_DIR: stateDir,
      NIWATERM_CONFIG_DIR: configDir,
      // macOSのbashが起動のたびにzshへの移行を促す文言を出し、画面の内容が揃わなくなるため
      BASH_SILENCE_DEPRECATION_WARNING: "1",
    }),
    stdout: log,
    stderr: log,
  });

  const app: TestApp = {
    niwa,
    root,
    configDir,
    stateDir,
    writeConfig,
    stop: async () => {
      await killTree(proc.pid);
      await proc.exited;
      if (process.env["NIWA_E2E_KEEP"]) return;
      // Windowsは終了直後もしばらくファイルを掴んでいることがあるため、消せなくても失敗にしない
      try {
        rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch {}
    },
  };

  try {
    await waitFor(async () => (await niwa.run(["ping"])).code === 0, {
      timeoutMs: options.startTimeoutMs ?? 60_000,
      message: `niwatermが起動しませんでした（ログ: ${join(root, "app.log")}）`,
    });
    // 起動直後の最初のタブはPTYの起動がwebviewのサイズ確定を待つため、captureできるまで待つ
    const tabId = await waitFor(
      async () => (await niwa.list()).workspaces[0]?.boards[0]?.tabs[0]?.id,
      {
        message: "最初のタブが作られませんでした",
      },
    );
    await waitFor(async () => (await niwa.run(["tab", "capture", "--tab", tabId])).code === 0, {
      message: "最初のタブの画面を取得できませんでした",
    });
  } catch (err) {
    await app.stop();
    throw err;
  }
  return app;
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
