// 設定VM（packages/core/config-vm.ts）を、Rust拡張の`ConfigVm`で動かす

import { ConfigVm } from "niwaterm-native";
import {
  type ConfigVmClient,
  type ConfigVmHost,
  createConfigVm as createClient,
} from "../../../packages/core/config-vm";

export type {
  ConfigVmClient,
  ConfigVmHost,
  ConfigVmLoadResult,
} from "../../../packages/core/config-vm";

export function createConfigVm(
  entry: string,
  packageEntry: string,
  host: ConfigVmHost,
): ConfigVmClient {
  return createClient((answer) => new ConfigVm(entry, packageEntry, answer), host);
}
