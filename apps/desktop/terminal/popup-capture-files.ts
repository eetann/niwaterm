// ポップアップの標準出力キャプチャ（`popup open --capture-stdout`）に使う一時ファイル。

import { AppInfo } from "niwaterm-native";
import type { PopupCaptureFiles } from "../../../packages/core/popup";
import { hostPlatform } from "../host-platform";

export const popupCaptureFiles: PopupCaptureFiles = {
  pathFor: (tabId) => {
    const sep = hostPlatform() === "win32" ? "\\" : "/";
    return `${AppInfo.tempDir().replace(/[\\/]+$/u, "")}${sep}niwaterm-popup-capture-${tabId}.out`;
  },
  // コマンドが始まる前に閉じた場合はファイルが無く、null
  take: (path) => AppInfo.takeFile(path),
};
