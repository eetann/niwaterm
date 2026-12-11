// Windows起動時にインストール済みのWSLディストロ・PowerShellを自動検出し、シェルプロファイルとして提供する。
// macOS/Linuxでは自動検出対象が無いため常に空配列を返す（configのshell.profilesのみが有効）。

import type { ShellProfile } from "@niwaterm/config";
import { parseWslListOutput, POWERSHELL_PROFILE } from "../core/shell-profiles";

const isWindows = process.platform === "win32";

/**
 * Windows起動時にインストール済みのWSLディストロ・PowerShellをシェルプロファイルとして検出する。
 * macOS/Linuxでは検出対象が無いため常に空配列を返す。wsl.exe不在・実行失敗時もPowerShellプロファイルは
 * 返す（WSL未インストール環境でも起動を妨げないため）
 */
export async function detectShellProfiles(): Promise<ShellProfile[]> {
  if (!isWindows) return [];
  const profiles: ShellProfile[] = [POWERSHELL_PROFILE];
  try {
    const proc = Bun.spawn(["wsl.exe", "--list", "--quiet"], {
      stdout: "pipe",
      stderr: "ignore",
      // 検出のたびにコンソールウィンドウが一瞬開くのを防ぐ
      // （詳細: docs/known-issues/windows-spawn-console-window-steals-focus.md）
      windowsHide: true,
    });
    const bytes = new Uint8Array(await new Response(proc.stdout).arrayBuffer());
    const exitCode = await proc.exited;
    if (exitCode === 0) {
      profiles.push(...parseWslListOutput(bytes));
    }
  } catch (err) {
    console.log(`[bun] failed to detect WSL distros: ${String(err)}`);
  }
  return profiles;
}
