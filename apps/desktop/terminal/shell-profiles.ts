// Windowsで、インストール済みのWSLディストロとPowerShellをシェルプロファイルとして見つける
// （タブバーの＋・コマンドパレットの「新しいタブ」に並ぶ）。Electrobun版のsrc/bun/shell-profiles.tsと同じ。

import type { ShellProfile } from "@niwaterm/config";
import { ShellRun } from "niwaterm-native";
import { parseWslListOutput, POWERSHELL_PROFILE } from "../../../src/core/shell-profiles";

/**
 * `wsl.exe --list --quiet`の出力（文字列）からプロファイルを作る。ShellRunは出力をUTF-8として読むので、
 * UTF-16LEで出たとき（古いWSL）の0x00と、読めなかったBOMを落としてから解く
 */
export function wslProfilesFromOutput(stdout: string): ShellProfile[] {
  return parseWslListOutput(new TextEncoder().encode(stdout.replace(/[\0�]/gu, "")));
}

/** PowerShellと、見つかったWSLディストロ。wsl.exeが無い・失敗してもPowerShellは返す */
export async function detectShellProfiles(): Promise<ShellProfile[]> {
  const profiles: ShellProfile[] = [POWERSHELL_PROFILE];
  try {
    const result: unknown = await new ShellRun({
      argv: ["wsl.exe", "--list", "--quiet"],
      // 対応しているWSLはUTF-8で出す
      env: { WSL_UTF8: "1" },
    }).wait();
    if (typeof result === "object" && result !== null) {
      const r = result as Record<string, unknown>;
      if (r["exitCode"] === 0 && typeof r["stdout"] === "string") {
        profiles.push(...wslProfilesFromOutput(r["stdout"]));
      }
    }
  } catch (err) {
    console.log(`[shell] WSLのディストロを見つけられませんでした: ${String(err)}`);
  }
  return profiles;
}
