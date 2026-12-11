// メインウィンドウのサイズ・位置をファイルへ保存する。保存先はworkspaces.jsonとは別ファイル
// （ウィンドウ枠はワークスペースの中身とライフサイクルが独立しており、片方が壊れてももう片方を巻き込まないため）。

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isValidFrame, type WindowFrame } from "../core/window-frame";
import { appSupportDir } from "./app-paths";

export function windowStateFilePath(): string {
  return join(appSupportDir(), "window.json");
}

interface PersistedWindowState extends WindowFrame {
  version: 1;
}

/** ファイルが無い・壊れている・値が不正のいずれでも例外を投げずnullを返す */
export function loadWindowState(path: string): WindowFrame | null {
  try {
    const data: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof data !== "object" || data === null) return null;
    const v = data as Record<string, unknown>;
    if (v["version"] !== 1) return null;
    const frame: WindowFrame = {
      x: Math.round(v["x"] as number),
      y: Math.round(v["y"] as number),
      width: Math.round(v["width"] as number),
      height: Math.round(v["height"] as number),
    };
    return isValidFrame(frame) ? frame : null;
  } catch {
    return null;
  }
}

// 同期書き込みにしているのは、アプリ終了イベント（will-close/before-quit）から呼ぶため。
// 非同期だとプロセスが先に終わって書き込みが落ちる
export function saveWindowState(path: string, frame: WindowFrame): void {
  const state: PersistedWindowState = {
    version: 1,
    x: Math.round(frame.x),
    y: Math.round(frame.y),
    width: Math.round(frame.width),
    height: Math.round(frame.height),
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`);
}
