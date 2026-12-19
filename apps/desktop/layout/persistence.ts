// ワークスペースの状態（workspaces.json）の読み書き（packages/core/state-files.ts）を、Rust拡張の
// 状態ファイルの読み書きで動かす

import { AppInfo } from "niwaterm-native";
import type { PersistedState } from "../../../packages/core/persistence";
import {
  createStateSaver as createCoreStateSaver,
  type LoadResult,
  loadPersistedState as loadCorePersistedState,
  type StateFiles,
} from "../../../packages/core/state-files";

export {
  type LoadResult,
  PERSISTED_BACKUP_FILE,
  PERSISTED_FILE,
  type StateFiles,
} from "../../../packages/core/state-files";

export const nativeStateFiles: StateFiles = {
  read: (name) => AppInfo.readStateFile(name),
  write: (name, text) => AppInfo.writeStateFile(name, text),
};

export function loadPersistedState(files: StateFiles = nativeStateFiles): LoadResult {
  return loadCorePersistedState(files);
}

export function createStateSaver(
  files: StateFiles = nativeStateFiles,
): (state: PersistedState) => void {
  return createCoreStateSaver(files);
}
