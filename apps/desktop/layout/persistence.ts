// ワークスペースの状態（workspaces.json）の読み書き。形式はコア（packages/core/persistence.ts）が決め、
// 置き場所は状態ディレクトリ。ファイルの読み書きはRust拡張が行う。

import { AppInfo } from "niwaterm-native";
import { parsePersistedState, type PersistedState } from "../../../packages/core/persistence";

export const PERSISTED_FILE = "workspaces.json";
export const PERSISTED_BACKUP_FILE = `${PERSISTED_FILE}.bak`;

/** 状態ファイルの読み書きの口（テストで差し替える） */
export interface StateFiles {
  read(name: string): string | null;
  write(name: string, text: string): void;
}

export const nativeStateFiles: StateFiles = {
  read: (name) => AppInfo.readStateFile(name),
  write: (name, text) => AppInfo.writeStateFile(name, text),
};

/**
 * 起動時の復元結果。"none"は一度も保存していない（初回起動）、"unreadable"は保存はあるが読めない。
 * 後者で真っ白な状態から保存を続けると、読めなかっただけのファイルを上書きして復旧できなくなるため、
 * 呼び出し側は"unreadable"の間は保存しない
 */
export type LoadResult =
  | { kind: "restored"; state: PersistedState; fromBackup: boolean }
  | { kind: "none" }
  | { kind: "unreadable"; reason: string };

type ReadResult =
  | { kind: "ok"; state: PersistedState }
  | { kind: "missing" }
  | { kind: "broken"; reason: string };

function readOne(files: StateFiles, name: string): ReadResult {
  try {
    const text = files.read(name);
    if (text === null) return { kind: "missing" };
    const state = parsePersistedState(JSON.parse(text));
    if (state) return { kind: "ok", state };
    return { kind: "broken", reason: `${name}: スキーマが一致しません` };
  } catch (err) {
    return { kind: "broken", reason: `${name}: ${String(err)}` };
  }
}

/** 例外は投げない。本体が読めなければ1世代前の控えへ落とす */
export function loadPersistedState(files: StateFiles = nativeStateFiles): LoadResult {
  const primary = readOne(files, PERSISTED_FILE);
  if (primary.kind === "ok") return { kind: "restored", state: primary.state, fromBackup: false };
  const backup = readOne(files, PERSISTED_BACKUP_FILE);
  if (backup.kind === "ok") return { kind: "restored", state: backup.state, fromBackup: true };
  if (primary.kind === "broken") return { kind: "unreadable", reason: primary.reason };
  if (backup.kind === "broken") return { kind: "unreadable", reason: backup.reason };
  return { kind: "none" };
}

/**
 * 状態を保存する関数を作る。直前に書いた内容と同じなら書かない。保存は端末の出力などレイアウトが
 * 変わらない更新でも呼ばれ、そのたびに書くとディスクへの書き込みが続き、控えも本体と同じ内容になるため
 */
export function createStateSaver(
  files: StateFiles = nativeStateFiles,
): (state: PersistedState) => void {
  let lastWritten: string | null = null;
  return (state) => {
    const text = JSON.stringify(state, null, 2);
    if (text === lastWritten) return;
    files.write(PERSISTED_FILE, text);
    // 書けたときだけ覚える。失敗した内容は次の保存でもう一度試す
    lastWritten = text;
  };
}
