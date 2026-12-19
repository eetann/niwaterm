// Windowsで、インストール済みのWSLディストロとPowerShellをシェルプロファイルとして見つける
// （packages/core/process-run.ts）。子プロセスはRust拡張のShellRunで動かす。

import type { ShellProfile } from "@niwaterm/config";
import { ShellRun } from "niwaterm-native";
import { detectShellProfiles as detect } from "../../../packages/core/process-run";

export function detectShellProfiles(): Promise<ShellProfile[]> {
  return detect((options) => new ShellRun(options).wait(), console.log);
}
