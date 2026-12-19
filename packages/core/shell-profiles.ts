// シェルプロファイルの組み立てと解決。

import type { ShellProfile } from "@niwaterm/config";

export const POWERSHELL_PROFILE: ShellProfile = {
  id: "powershell",
  name: "PowerShell",
  command: "powershell.exe -NoLogo",
};

function toWslProfileId(distroName: string): string {
  return `wsl-${distroName.replace(/[^A-Za-z0-9_.-]/g, "-")}`;
}

/** サンプル区間の奇数バイトの大半が0x00ならUTF-16LEらしいと判定する（ASCII範囲の文字列が対象のため） */
function looksUtf16Le(bytes: Uint8Array): boolean {
  const sampleLen = Math.min(bytes.length, 40);
  if (sampleLen < 4) return false;
  let zeroOdd = 0;
  let count = 0;
  for (let i = 1; i < sampleLen; i += 2) {
    count++;
    if (bytes[i] === 0) zeroOdd++;
  }
  return count > 0 && zeroOdd / count > 0.5;
}

/**
 * wsl.exeの出力をデコードする。コンソールAPI由来でパイプ経由でもUTF-16LEになることがある既知の挙動
 * （BOM付き・無しいずれもありうる）のため、BOMまたはバイトパターンから判定してデコードする。
 * 実機（Windows）でしか最終確認できていない
 */
function decodeWslOutput(bytes: Uint8Array): string {
  const hasBom = bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe;
  if (hasBom) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (looksUtf16Le(bytes)) return new TextDecoder("utf-16le").decode(bytes);
  return new TextDecoder("utf-8").decode(bytes);
}

/** 印字可能文字（コードポイント0x20未満の制御文字を除く）だけを残す */
function stripControlChars(line: string): string {
  let result = "";
  for (const ch of line) {
    if ((ch.codePointAt(0) ?? 0) >= 0x20) result += ch;
  }
  return result;
}

/** `wsl.exe --list --quiet`の出力からディストロ名を抽出し、シェルプロファイルへ変換する */
export function parseWslListOutput(bytes: Uint8Array): ShellProfile[] {
  return wslProfilesFromLines(decodeWslOutput(bytes));
}

/**
 * 文字列として受け取った`wsl.exe --list --quiet`の出力からプロファイルを作る。子プロセスの出力を
 * UTF-8として読む呼び出し元向けで、UTF-16LEで出たとき（古いWSL）の0x00と、読めなかったBOM（U+FFFD）を落として解く
 */
export function wslProfilesFromText(stdout: string): ShellProfile[] {
  return wslProfilesFromLines(stdout.replace(/[\0�]/gu, ""));
}

function wslProfilesFromLines(text: string): ShellProfile[] {
  const names = text
    .split(/\r?\n/)
    .map((line) => stripControlChars(line).trim())
    .filter((line) => line.length > 0);
  return names.map((name) => ({
    id: toWslProfileId(name),
    name: `WSL: ${name}`,
    command: `wsl.exe -d ${name}`,
  }));
}

export type ResolveShellProfileResult =
  | { ok: true; command: string | undefined }
  | { ok: false; error: string };

/**
 * shellProfileIdをshell.tsのcommand文字列に解決する。IDがundefinedならcommandもundefined
 * （デフォルトシェルへフォールバックする指示）。未知のIDはエラーを返す
 * （index.tsのRPCハンドラ・ipc-handler.tsの/new-tab両方から共通で使う）
 */
export function resolveShellProfileCommand(
  profiles: ShellProfile[],
  shellProfileId: string | undefined,
): ResolveShellProfileResult {
  if (shellProfileId === undefined) return { ok: true, command: undefined };
  const profile = profiles.find((p) => p.id === shellProfileId);
  if (!profile) return { ok: false, error: `unknown shellProfileId: ${shellProfileId}` };
  return { ok: true, command: profile.command };
}
