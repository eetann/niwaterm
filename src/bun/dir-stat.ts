import { statSync } from "node:fs";
import { stat } from "node:fs/promises";

/** ディレクトリとして存在するか */
export async function statIsDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 一度きりの同期チェック。新しいタブを開く瞬間のcwd判定（core/board-worktree.ts）のように、
 * 頻度が低く結果の鮮度が要る場面だけで使う。描画経路ではcreateDirExistenceCacheを使うこと
 */
export function dirExistsSync(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
