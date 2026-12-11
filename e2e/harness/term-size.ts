// タブの端末サイズ（PTYのwinsize）をシェルから読む。PTYを誤ったサイズで起動する不具合は、
// 後からresizeで直っても起動直後にサイズを読んだTUIが固着するため、「起動した瞬間のサイズ」と
// 「今のサイズ」の両方を見られるようにする。

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Niwa } from "./niwa";

export interface TermSize {
  rows: number;
  cols: number;
}

const isWindows = process.platform === "win32";

/**
 * 起動した瞬間の端末サイズを`START=<rows>x<cols>`と出してから、テスト用の素のシェルになる
 * 起動コマンド。shell.defaultへ設定する。設定のシェルは空白で分割されるだけでクォートを
 * 解釈しないため、処理はdirへ書いたスクリプトに置く
 */
export function startSizeReportingShell(dir: string): string {
  if (isWindows) {
    const script = join(dir, "report-start-size.ps1");
    writeFileSync(
      script,
      '$s = $Host.UI.RawUI.WindowSize\r\nWrite-Output "START=$($s.Height)x$($s.Width)"\r\n',
    );
    return `powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -NoExit -File ${script}`;
  }
  const script = join(dir, "report-start-size.sh");
  writeFileSync(
    script,
    'echo "START=$(stty size | tr " " x)"\nexec /bin/bash --noprofile --norc\n',
  );
  return `/bin/bash ${script}`;
}

function parseSize(text: string, label: string): TermSize | undefined {
  const matches = [...text.matchAll(new RegExp(`${label}=(\\d+)x(\\d+)`, "g"))];
  const last = matches.at(-1);
  if (!last) return undefined;
  return { rows: Number(last[1]), cols: Number(last[2]) };
}

/** startSizeReportingShellで起動したタブの、起動した瞬間のサイズ */
export async function startSize(niwa: Niwa, tabId: string): Promise<TermSize> {
  const text = await niwa.waitForCapture(tabId, (t) => parseSize(t, "START") !== undefined);
  return parseSize(text, "START")!;
}

let sequence = 0;

/** タブのシェルに今の端末サイズを出させて読む */
export async function currentSize(niwa: Niwa, tabId: string): Promise<TermSize> {
  // 打ち込んだ行そのものは`<label>=$(`の形で数字が続かないので、出力とは取り違えない
  const label = `NOW${++sequence}`;
  const line = isWindows
    ? `$s = $Host.UI.RawUI.WindowSize; echo "${label}=$($s.Height)x$($s.Width)"`
    : `echo "${label}=$(stty size | tr ' ' x)"`;
  await niwa.sendLine(tabId, line);
  const text = await niwa.waitForCapture(tabId, (t) => parseSize(t, label) !== undefined);
  return parseSize(text, label)!;
}
