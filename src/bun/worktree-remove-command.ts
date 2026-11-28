// サイドバーから`niwa worktree remove`をポップアップで実行するためのコマンド組み立て。
// 削除の本体（ガード判定・フック・Boardを閉じる）はCLI側にしか無いので、アプリからも同じCLIを呼ぶ。
import { basename, dirname } from "node:path";

export interface WorktreeRemoveCommandOptions {
  deleteBranch: boolean;
  force: boolean;
}

export interface WorktreeRemoveInvocation {
  /** ポップアップを開くディレクトリ */
  cwd: string;
  command: string;
}

/**
 * アプリ名に対応するCLIのコマンド名。wipはdaily側の`niwa`と取り合わないよう
 * `mise run cli:link`が`niwa-dev`という別名でリンクしている
 */
export function cliCommandName(appVariant: string): string {
  return appVariant === "niwaterm-wip" ? "niwa-dev" : "niwa";
}

/**
 * ワークツリーの親ディレクトリで開き、対象はディレクトリ名を`--cwd`に渡して指す。
 * - 絶対パスを引数に渡さないのは、WSLのシェルで実行するとアプリが持つWindows側のパス
 *   （`\\wsl.localhost\...`）をCLIが解決できないため。cwdならPTYの起動時にWSL側へ読み替えられる
 * - ワークツリー自体をcwdにしないのは、PowerShellの`-Command`はシェルが親として残り、
 *   Windowsではカレントディレクトリにしているプロセスがあるとディレクトリを消せないため
 *
 * シェルによって引用の規則が違うため、sh・PowerShellの両方で同じ意味になる単一引用符で囲う。
 * 単一引用符を含む名前は両者で書き方が分かれるのでnullを返す
 */
export function buildWorktreeRemoveInvocation(
  appVariant: string,
  worktreePath: string,
  opts: WorktreeRemoveCommandOptions,
): WorktreeRemoveInvocation | null {
  const name = basename(worktreePath);
  if (name.length === 0 || name.includes("'")) return null;
  const command = [
    cliCommandName(appVariant),
    "worktree",
    "remove",
    ...(opts.deleteBranch ? ["--delete-branch"] : []),
    ...(opts.force ? ["--force"] : []),
    "--cwd",
    `'${name}'`,
    ".",
  ].join(" ");
  return { cwd: dirname(worktreePath), command };
}
