// niwa.shell.run（tmuxのrun-shell相当）。PTYを使わずにシェルのコマンドを1回動かす。
// シェルごとの包み方（-Command・-l -i -c・WSLのbash経由）はタブと同じpackages/core/shell-command.tsで組む。

import { ShellRun } from "niwaterm-native";
import type { ShellRunOptions, ShellRunResult } from "../../../packages/core/niwa-api";
import { appendCommandArgs, shellCommand } from "../../../packages/core/shell-command";
import { applyWslCdArg } from "../../../packages/core/wsl-cwd";
import { hostPlatform } from "../host-platform";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export async function runShellCommand(
  command: string,
  opts: ShellRunOptions,
): Promise<ShellRunResult> {
  const argv = shellCommand(opts.shell, hostPlatform());
  const cwd = applyWslCdArg(argv, opts.cwd, hostPlatform());
  appendCommandArgs(argv, command, undefined);
  const result: unknown = await new ShellRun({ argv, cwd, env: opts.env }).wait();
  if (!isRecord(result)) throw new Error("niwa.shell.run: the command was abandoned");
  if (typeof result["error"] === "string") throw new Error(`niwa.shell.run: ${result["error"]}`);
  return {
    // シグナルで終わったなど、終了コードが無いときは失敗として扱う
    exitCode: typeof result["exitCode"] === "number" ? result["exitCode"] : -1,
    stdout: typeof result["stdout"] === "string" ? result["stdout"] : "",
    stderr: typeof result["stderr"] === "string" ? result["stderr"] : "",
  };
}
