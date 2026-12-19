// PTYを使わずに子プロセスを1回動かす（`niwa.shell.run`・gitの問い合わせ・WSLのディストロ探し）。
// 起動そのものは呼び出し側（GUIのRust拡張の`ShellRun`・サーバーの宿主関数）が行い、ここはシェルごとの
// 包み方と結果の読み取りを揃える。

import type { ShellProfile } from "@niwaterm/config";
import type { HostPlatform } from "./host-platform";
import type { ShellRunOptions, ShellRunResult } from "./niwa-api";
import { appendCommandArgs, shellCommand } from "./shell-command";
import { POWERSHELL_PROFILE, wslProfilesFromText } from "./shell-profiles";
import { applyWslCdArg } from "./wsl-cwd";

export interface RunProcessOptions {
  argv: string[];
  /** 省略時はホームディレクトリ */
  cwd?: string;
  env?: Record<string, string>;
}

/** 子プロセスを動かして終わるまで待つ。答えは`{ exitCode, stdout, stderr }`か`{ error }` */
export type RunProcess = (options: RunProcessOptions) => Promise<unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** タブと同じ包み方（packages/core/shell-command.ts）でシェルのコマンドを1回動かす関数を作る */
export function createShellRunner(
  run: RunProcess,
  platform: HostPlatform,
): (command: string, opts: ShellRunOptions) => Promise<ShellRunResult> {
  return async (command, opts) => {
    const argv = shellCommand(opts.shell, platform);
    const cwd = applyWslCdArg(argv, opts.cwd, platform);
    appendCommandArgs(argv, command, undefined);
    const result = await run({ argv, cwd, env: opts.env });
    if (!isRecord(result)) throw new Error("niwa.shell.run: the command was abandoned");
    if (typeof result["error"] === "string") throw new Error(`niwa.shell.run: ${result["error"]}`);
    return {
      // シグナルで終わったなど、終了コードが無いときは失敗として扱う
      exitCode: typeof result["exitCode"] === "number" ? result["exitCode"] : -1,
      stdout: typeof result["stdout"] === "string" ? result["stdout"] : "",
      stderr: typeof result["stderr"] === "string" ? result["stderr"] : "",
    };
  };
}

/**
 * Windowsで、PowerShellとインストール済みのWSLディストロをシェルプロファイルとして見つける
 * （タブバーの＋・コマンドパレットの「新しいタブ」に並ぶ）。wsl.exeが無い・失敗してもPowerShellは返す
 */
export async function detectShellProfiles(
  run: RunProcess,
  log: (message: string) => void,
): Promise<ShellProfile[]> {
  const profiles: ShellProfile[] = [POWERSHELL_PROFILE];
  try {
    const result = await run({
      argv: ["wsl.exe", "--list", "--quiet"],
      // 対応しているWSLはUTF-8で出す
      env: { WSL_UTF8: "1" },
    });
    if (isRecord(result) && result["exitCode"] === 0 && typeof result["stdout"] === "string") {
      profiles.push(...wslProfilesFromText(result["stdout"]));
    }
  } catch (err) {
    log(`[shell] WSLのディストロを見つけられませんでした: ${String(err)}`);
  }
  return profiles;
}
