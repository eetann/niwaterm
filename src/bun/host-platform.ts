import type { HostPlatform } from "../core/host-platform";

/** 動いているOS。対応しているのはmacOS・Windowsで、それ以外（テストを流すWSL等）はlinuxとして扱う */
export const HOST_PLATFORM: HostPlatform =
  process.platform === "win32" || process.platform === "darwin" ? process.platform : "linux";
