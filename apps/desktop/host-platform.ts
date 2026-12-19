// 実行中のOS。コアの`HostPlatform`はNodeの名前（nshの`process.platform`は"windows"・"macos"）で受け取る。

import { platform as nshPlatform } from "process";
import type { HostPlatform } from "../../packages/core/host-platform";

export function hostPlatform(): HostPlatform {
  if (nshPlatform === "windows") return "win32";
  if (nshPlatform === "macos") return "darwin";
  return "linux";
}
