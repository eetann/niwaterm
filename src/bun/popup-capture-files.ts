// ポップアップの標準出力キャプチャ（`popup open --capture-stdout`）に使う一時ファイル。
import { readFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PopupCaptureFiles } from "../core/popup";

export const popupCaptureFiles: PopupCaptureFiles = {
  pathFor: (tabId) => join(tmpdir(), `niwaterm-popup-capture-${tabId}.out`),
  take(path) {
    let bytes: Uint8Array | null = null;
    try {
      bytes = readFileSync(path);
    } catch {
      // コマンドが始まる前に閉じた場合はファイルが無い
    }
    try {
      unlinkSync(path);
    } catch {}
    return bytes;
  },
};
