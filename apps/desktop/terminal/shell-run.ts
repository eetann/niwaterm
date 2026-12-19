// niwa.shell.run（tmuxのrun-shell相当）。PTYを使わずにシェルのコマンドを1回動かす。
// シェルごとの包み方はpackages/core/process-run.tsが組み、起動はRust拡張のShellRunが行う。

import { ShellRun } from "niwaterm-native";
import type { ShellRunOptions, ShellRunResult } from "../../../packages/core/niwa-api";
import { createShellRunner } from "../../../packages/core/process-run";
import { hostPlatform } from "../host-platform";

export function runShellCommand(command: string, opts: ShellRunOptions): Promise<ShellRunResult> {
  return createShellRunner((options) => new ShellRun(options).wait(), hostPlatform())(
    command,
    opts,
  );
}
