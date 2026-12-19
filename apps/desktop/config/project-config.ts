// プロジェクトローカル設定（packages/core/project-config.ts）を、Rust拡張のファイルの確認・設定VM・
// シェルの実行で読む

import type { LayoutsConfig } from "@niwaterm/config";
import { AppInfo, ConfigVm } from "niwaterm-native";
import type { LayoutSource } from "../../../packages/core/layout-presets";
import {
  createLayoutSource as createCoreLayoutSource,
  type ProjectConfigHost,
} from "../../../packages/core/project-config";
import { hostPlatform } from "../host-platform";
import { runShellCommand } from "../terminal/shell-run";

function nativeHost(): ProjectConfigHost {
  return {
    platform: hostPlatform(),
    dirExists: (path) => AppInfo.dirExists(path),
    fileExists: (path) => AppInfo.fileExists(path),
    packageEntry: AppInfo.configPackageEntry() ?? null,
    openConfigVm: (entry, packageEntry) => (answer) => new ConfigVm(entry, packageEntry, answer),
    runShell: runShellCommand,
    log: (level, message) => (level === "error" ? console.error(message) : console.log(message)),
  };
}

/** グローバル設定のlayoutsと、ディスク上のプロジェクトローカル設定を合わせたプリセットの読み出し元 */
export function createLayoutSource(global: LayoutsConfig): LayoutSource {
  return createCoreLayoutSource(global, nativeHost());
}
