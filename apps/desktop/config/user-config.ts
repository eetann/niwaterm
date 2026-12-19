// 設定ファイルのホットリロード（packages/core/user-config.ts）を、Rust拡張の`ConfigVm`・`ConfigWatcher`で動かす

import { ConfigVm, ConfigWatcher } from "niwaterm-native";
import type { ConfigVmHost } from "../../../packages/core/config-vm";
import {
  type UserConfigOptions as CoreOptions,
  type UserConfigWatch,
  watchUserConfig as watchCore,
} from "../../../packages/core/user-config";

export type { UserConfigWatch } from "../../../packages/core/user-config";

export interface UserConfigOptions extends Omit<CoreOptions, "open" | "watch"> {
  /** `@niwaterm/config`として読ませるファイル */
  packageEntry: string;
  host: ConfigVmHost;
}

export function watchUserConfig(options: UserConfigOptions): UserConfigWatch {
  return watchCore({
    ...options,
    open: (answer) => new ConfigVm(options.entry, options.packageEntry, answer),
    watch: (paths) => new ConfigWatcher(paths),
  });
}
