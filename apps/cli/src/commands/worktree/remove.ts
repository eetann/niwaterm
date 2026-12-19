import { define } from "gunshi";
import { failAndExit } from "../../cli-error";
import {
  closeBoard,
  type IpcEndpoint,
  resolveIpcEndpoint,
  resolveTarget,
  toAppAccessiblePath,
} from "../../ipc-client";
import { findWorktreeBoards } from "../../worktree/board";
import { resolveWorktreeSettings, worktreeDirSourcesFor } from "../../worktree/config";
import {
  deleteBranch,
  listWorktrees,
  mainWorktree,
  removeWorktree,
  type WorktreeEntry,
} from "../../worktree/git";
import {
  inspectWorktree,
  isInsideWorktree,
  removalBlockers,
  resolveRemovalTargets,
  runRemoveHooks,
  type WorktreeRemovalState,
} from "../../worktree/remove";
import { ensureProjectTrust } from "../../worktree/trust";

/** 複数行の理由を箇条書きの1項目へ畳む。2行目以降は先頭のマーカー分だけ下げる */
function bullet(reason: string): string {
  const [head, ...rest] = reason.split("\n");
  return [`  - ${head}`, ...rest.map((line) => `    ${line}`)].join("\n");
}

/** 失敗理由をまとめて報告して終了する。1件だけならそのまま続け、複数なら箇条書きにする */
function failWithReasons(reasons: string[], hint: string): never {
  const only = reasons.length === 1 ? reasons[0] : undefined;
  const body = only === undefined ? `\n${reasons.map(bullet).join("\n")}` : ` ${only}`;
  failAndExit(`worktree removeに失敗しました:${body}${hint}`);
}

/**
 * `--force`無しでは消せない対象を、理由付きで並べる（reasonsが空配列なら全部消してよい）。
 * 判定に使った状態もパスごとに返し、ブランチ削除で取り込み済みかどうかを引けるようにする
 */
async function blockedReasons(
  repoRoot: string,
  targets: WorktreeEntry[],
): Promise<{ reasons: string[]; states: Map<string, WorktreeRemovalState> }> {
  const reasons: string[] = [];
  const states = new Map<string, WorktreeRemovalState>();
  for (const entry of targets) {
    const state = await inspectWorktree(repoRoot, entry);
    states.set(entry.path, state);
    const blockers = removalBlockers(state);
    if (blockers.length === 0) continue;
    reasons.push(
      `${entry.path} は削除しませんでした:\n${blockers.map((blocker) => `  - ${blocker}`).join("\n")}`,
    );
  }
  return { reasons, states };
}

/**
 * このCLIを実行しているタブが属するBoard。分からなければnull。
 * `NIWATERM_TAB_ID`が無いまま解決させるとアクティブなBoardが返るため、環境変数がある場合だけ問う
 * （niwatermの外から実行した場合は閉じてもCLIが死なないので、除外してはいけない）。
 * ポップアップはワークスペース単位でBoardを閉じても残るため、ポップアップから実行した場合もnull
 */
async function selfBoardId(endpoint: IpcEndpoint): Promise<string | null> {
  const tabId = process.env["NIWATERM_TAB_ID"];
  if (tabId === undefined) return null;
  const resolved = await resolveTarget(endpoint, tabId);
  return resolved.ok && !resolved.target.popup ? resolved.target.boardId : null;
}

/**
 * それらのワークツリーで開いたBoardを閉じる。**このCLIを実行しているタブが属するBoardは閉じない**。
 * 閉じるとそのタブのPTYが落ち、シェルごとCLI自身が巻き添えで殺されるため、残りのBoardも
 * 閉じられず出力と終了コードも受け取れなくなる。閉じられないBoard（ワークスペースも1つだけの
 * 状態での最後の1つ等）があっても削除自体は済んでいるので警告に留める
 */
async function closeWorktreeBoards(paths: string[]): Promise<void> {
  const endpoint = resolveIpcEndpoint();
  const self = await selfBoardId(endpoint);
  const seen = new Set<string>();
  for (const path of paths) {
    const found = await findWorktreeBoards(endpoint, toAppAccessiblePath(endpoint, path));
    if (!found.ok) {
      console.error(`warning: ${path} に対応するBoardを探せませんでした: ${found.error}`);
      continue;
    }
    for (const board of found.boards) {
      if (seen.has(board.boardId)) continue;
      seen.add(board.boardId);
      if (board.boardId === self) {
        console.error(
          `warning: Board ${board.boardId} はこのコマンドを実行しているBoardのため閉じません（cwdが消えたタブが残ります）`,
        );
        continue;
      }
      const closed = await closeBoard(endpoint, board.boardId);
      if (closed.ok) console.log(`board closed: ${board.boardId}`);
      else console.error(`warning: Board ${board.boardId} を閉じられませんでした: ${closed.error}`);
    }
  }
}

/**
 * ブランチを消す。消せなかった場合の理由を返す（消し終えたワークツリーは戻せないので、
 * ここで止めずに呼び出し側でまとめて報告する）。
 * integratedIntoがあれば`git branch -D`で消す。squashマージ済みのブランチは`-d`だと
 * 未マージとして拒まれるが、変更はリモートのデフォルトブランチに入っていて失うものが無いため
 */
async function removeBranch(
  repoRoot: string,
  entry: WorktreeEntry,
  force: boolean,
  integratedInto: string | null,
): Promise<string | null> {
  if (entry.branch === null) {
    console.error(
      `warning: ${entry.path} はdetached HEADのワークツリーのため--delete-branchは使われません`,
    );
    return null;
  }
  const deleted = await deleteBranch({
    repoRoot,
    branch: entry.branch,
    force: force || integratedInto !== null,
  });
  if (!deleted.ok) return deleted.error;
  console.log(
    integratedInto === null
      ? `branch removed: ${entry.branch}`
      : `branch removed: ${entry.branch} (${integratedInto.replace(/^refs\/remotes\//, "")}へ取り込み済み)`,
  );
  return null;
}

export default define({
  name: "remove",
  description: "ワークツリーを削除し、対応するBoardを閉じる",
  args: {
    worktree: {
      type: "positional",
      required: true,
      multiple: true,
      description:
        "削除するワークツリー（ブランチ名・パス・ディレクトリ名のいずれか）。スペース区切りで複数指定できる",
    },
    force: {
      type: "boolean",
      short: "f",
      description:
        "未コミットの変更・未pushのコミット・ロックがあっても削除する（--delete-branchも未マージのブランチを消すようになる）",
    },
    "delete-branch": {
      type: "boolean",
      description:
        "ワークツリーを消した後、そのブランチも削除する（省略時は残す）。未マージのブランチは--forceも必要",
    },
    "keep-board": {
      type: "boolean",
      description:
        "そのワークツリーで開いたBoardを閉じずに残す（省略時は閉じる。cwdが消えたタブが残る）",
    },
    trust: {
      type: "boolean",
      description:
        "プロジェクトローカル設定（<repoRoot>/.niwaterm/config.ts）の確認を省いて信頼する",
    },
    cwd: {
      type: "string",
      description:
        "対象リポジトリを探す起点ディレクトリ（省略時はこのコマンドを実行したディレクトリ）",
    },
  },
  run: async (ctx) => {
    const cwd = ctx.values.cwd ?? process.cwd();
    const force = ctx.values.force === true;

    const list = await listWorktrees(cwd);
    if (!list.ok) failAndExit(`worktree removeに失敗しました: ${list.error}`);
    const main = mainWorktree(list.worktrees);
    if (!main) {
      failAndExit("worktree removeに失敗しました: メインワークツリーを特定できませんでした");
    }
    const repoRoot = main.path;

    const found = resolveRemovalTargets(list.worktrees, ctx.values.worktree, cwd);
    if (!found.ok) failWithReasons(found.errors, "");
    const targets = found.targets;

    let states = new Map<string, WorktreeRemovalState>();
    if (!force) {
      const blocked = await blockedReasons(repoRoot, targets);
      if (blocked.reasons.length > 0) {
        failWithReasons(blocked.reasons, "\n無視して削除するには--forceを付けてください");
      }
      states = blocked.states;
    }

    // プロジェクトローカル設定はimportした時点でコードが走るため、読む前に承認を取る。
    // 消せない対象があるときに確認を出さずに済むよう、ガード判定の後で取る
    const trust = await ensureProjectTrust(repoRoot, { assumeTrusted: ctx.values.trust === true });
    const settings = await resolveWorktreeSettings(worktreeDirSourcesFor(repoRoot), {
      includeProject: trust === "trusted",
    });

    // Windowsはカレントディレクトリにしているプロセスがあるとディレクトリを消せないため、
    // 自分のcwdだけでも先に外しておく（同じワークツリーで動いている他のシェルまでは面倒を見られない）
    if (targets.some((entry) => isInsideWorktree(entry.path, process.cwd()))) {
      process.chdir(repoRoot);
    }

    const removedPaths: string[] = [];
    const failures: string[] = [];
    let branchFailed = false;
    let beforeHookFailed = false;
    for (const entry of targets) {
      const hookCtx = { repoRoot, worktreePath: entry.path, branch: entry.branch, force };
      if (settings.onBeforeRemove.length > 0) {
        console.log(
          `running worktree onBeforeRemove hook (${settings.onBeforeRemove.length}): ${entry.path}`,
        );
      }
      // 実体ディレクトリが無いワークツリーへはchdirできないので、メインワークツリーで走らせる
      const beforeError = await runRemoveHooks(
        settings.onBeforeRemove,
        hookCtx,
        entry.prunable ? repoRoot : entry.path,
      );
      if (beforeError !== null) {
        if (!force) {
          beforeHookFailed = true;
          failures.push(
            `${entry.path} は削除しませんでした: 削除前フックが失敗しました: ${beforeError}`,
          );
          continue;
        }
        console.error(
          `warning: ${entry.path} の削除前フックが失敗しましたが、--forceのため削除を続けます: ${beforeError}`,
        );
      }

      const removed = await removeWorktree({ repoRoot, path: entry.path, force });
      if (!removed.ok) {
        failures.push(`${entry.path} を削除できませんでした: ${removed.error}`);
        continue;
      }
      console.log(`removed: ${entry.path}`);
      removedPaths.push(entry.path);
      if (ctx.values["delete-branch"] === true) {
        const branchError = await removeBranch(
          repoRoot,
          entry,
          force,
          states.get(entry.path)?.integratedInto ?? null,
        );
        if (branchError !== null) {
          branchFailed = true;
          failures.push(
            `ブランチ ${entry.branch} を削除できませんでした（ワークツリー ${entry.path} は削除済みです）: ${branchError}`,
          );
        }
      }

      if (settings.onRemove.length > 0) {
        console.log(`running worktree onRemove hook (${settings.onRemove.length}): ${entry.path}`);
      }
      const afterError = await runRemoveHooks(settings.onRemove, hookCtx, repoRoot);
      if (afterError !== null) {
        failures.push(
          `${entry.path} の削除後フックが失敗しました（ワークツリーは削除済みです）: ${afterError}`,
        );
      }
    }

    if (ctx.values["keep-board"] !== true && removedPaths.length > 0) {
      await closeWorktreeBoards(removedPaths);
    }

    if (failures.length > 0) {
      const hints = [
        ...(branchFailed && !force
          ? ["未マージのブランチも削除するには--forceを付けてください"]
          : []),
        ...(beforeHookFailed
          ? ["削除前フックの失敗を無視して削除するには--forceを付けてください"]
          : []),
      ];
      failWithReasons(failures, hints.map((hint) => `\n${hint}`).join(""));
    }
  },
});
