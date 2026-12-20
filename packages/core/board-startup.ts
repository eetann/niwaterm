// Boardへの起動時レイアウトの紐づけ（CLIの`board startup`とサイドバーの右クリックメニューの
// 共通処理）。
//
// プロジェクトローカル由来のプリセットを"layout"へ紐づける操作にはtrustの同意が要る。
// 紐づけると以後アプリ起動のたびにそのリポジトリの.niwaterm/config.tsが評価され、プリセットの
// commandが実行されるため（詳細: apps/cli/src/layout-trust.ts）。同意の取り方は入口ごとに
// 異なる（CLIはTTYのy/N、サイドバーはwebviewのモーダル）が、ゲート自体は入口が増えても
// 1箇所であり続けるようここへ集約する。

import type { ShellProfile } from "@niwaterm/config";
import { isBuiltinLayoutName } from "./builtin-layouts";
import { applyBuiltinLayout, applyLayoutPreset, type ApplyLayoutResult } from "./layout-apply";
import type { BoardRestoreMode, PersistedBoardStartup } from "./persistence";
import { type LayoutSource, resolveLayoutPresetByName } from "./layout-presets";
import type { BoardId } from "./workspace";
import type { WorkspaceManager } from "./workspace-manager";

/** 紐づけの操作。"clear"は紐づけ自体の解除で、永続化されるBoardRestoreModeには載らない */
export type BoardStartupMode = BoardRestoreMode | "clear";

/** trustの同意が要る操作を拒否したときに、確認プロンプトを出す側へ渡す情報 */
export interface BoardStartupTrustRequest {
  projectRoot: string;
  preset: string;
}

/**
 * 起動時レイアウトへの紐づけにtrustの同意が要るかを判定する。同意が必要なら拒否用の応答を、
 * 不要（グローバル設定由来、または同意済み）ならnullを返す。
 *
 * 紐づけを作る経路（CLIの`layout apply --startup`／`board startup layout`／`worktree new`・
 * `worktree open`の`--layout`、サイドバーの右クリックメニュー）はどれもここを通す。判定と文面が
 * 散らばると、入口が増えたときに片方だけ素通しになる事故が起きるため。
 * worktree系だけは同意の取り方が違い、ワークツリーの承認（apps/cli/src/worktree/trust.ts）を
 * そのままtrustとして渡す
 */
export function checkLayoutTrust(
  bindsStartup: boolean,
  projectRoot: string | null,
  trust: boolean | undefined,
  preset: string,
): { needsTrust: BoardStartupTrustRequest; error: string } | null {
  if (!bindsStartup || !projectRoot || trust) return null;
  return {
    needsTrust: { projectRoot, preset },
    error: `layout "${preset}" is defined in ${projectRoot}/.niwaterm/config.ts. Applying it at startup runs that repository's code and commands on every launch. Confirm interactively, or pass --trust if you trust it.`,
  };
}

/**
 * 起動時に組み直すときのcwdの基準として、PersistedBoardStartupへ記録する分を組み立てる。
 * projectRootがあればそれ自体が基準になる（applyLayoutPresetのbaseCwdはprojectRoot優先）ため、
 * 実行ディレクトリは記録しない
 */
export function startupCwdFields(
  projectRoot: string | null,
  cwd: string | undefined,
): { projectRoot?: string; cwd?: string } {
  if (projectRoot) return { projectRoot };
  return cwd !== undefined ? { cwd } : {};
}

export type ChangeBoardStartupResult =
  | { ok: true; boardId: BoardId; startup: PersistedBoardStartup | null }
  | {
      ok: false;
      error: string;
      /** HTTPで返す場合のステータス。trust待ちは失敗ではなく再送を促す応答なので付かない */
      status?: 400 | 404;
      needsTrust?: BoardStartupTrustRequest;
    };

/** changeBoardStartupが触るWorkspaceManagerの部分。テストから差し替えられるよう最小限に絞る */
export interface BoardStartupStore {
  hasBoard: (boardId: BoardId) => boolean;
  getBoardStartup: (boardId: BoardId) => PersistedBoardStartup | null;
  setBoardStartup: (boardId: BoardId, startup: PersistedBoardStartup | null) => boolean;
}

export interface ChangeBoardStartupInput {
  boardId: BoardId;
  mode: BoardStartupMode;
  /** 紐づけるプリセット名。省略時は既に紐づいているプリセットを解決元ごと引き継ぐ */
  preset?: string;
  /**
   * presetの解決元（プロジェクトローカル）を探す起点ディレクトリ。
   * グローバル設定由来のpresetならタブのcwdの基準としても記録される（PersistedBoardStartup.cwd）
   */
  cwd?: string;
  /** プロジェクトローカル由来のプリセットを"layout"へ紐づける同意が取れているか */
  trust?: boolean;
}

export async function changeBoardStartup(
  store: BoardStartupStore,
  source: LayoutSource,
  input: ChangeBoardStartupInput,
): Promise<ChangeBoardStartupResult> {
  const { boardId } = input;
  if (!store.hasBoard(boardId)) {
    return { ok: false, status: 404, error: `board not found: ${boardId}` };
  }
  if (input.mode === "clear") {
    store.setBoardStartup(boardId, null);
    return { ok: true, boardId, startup: null };
  }
  const existing = store.getBoardStartup(boardId);
  const preset = input.preset ?? existing?.preset;
  if (!preset) {
    return {
      ok: false,
      status: 400,
      error: `board ${boardId} has no layout preset; pass preset to associate one`,
    };
  }
  // presetを明示指定されたときだけ解決し直す。省略時は既存の紐づけ（解決元・cwd込み）を引き継ぎ、
  // 別ディレクトリからmodeだけ切り替えても解決元が入れ替わらないようにする。
  // tabCwdを引き継ぐのも省略時だけ。presetを指定し直す操作は「このディレクトリで組み直す」
  // 意思表示なので、古い基準ディレクトリが新しい指定を上書きしないようにする
  let projectRoot: string | null;
  let cwd: string | undefined;
  let tabCwd: string | undefined;
  if (input.preset !== undefined) {
    const resolved = await resolveLayoutPresetByName(input.preset, input.cwd, source);
    if (!resolved) return { ok: false, status: 404, error: `layout not found: ${preset}` };
    projectRoot = resolved.projectRoot;
    cwd = input.cwd;
  } else {
    projectRoot = existing?.projectRoot ?? null;
    cwd = existing?.cwd;
    tabCwd = existing?.tabCwd;
    const stillExists = projectRoot
      ? (await source.loadProjectLayouts(projectRoot))[preset] !== undefined
      : source.global[preset] !== undefined || isBuiltinLayoutName(preset);
    if (!stillExists) return { ok: false, status: 404, error: `layout not found: ${preset}` };
  }
  const denied = checkLayoutTrust(input.mode === "layout", projectRoot, input.trust, preset);
  if (denied) return { ok: false, ...denied };
  const startup: PersistedBoardStartup = {
    preset,
    restoreMode: input.mode,
    ...startupCwdFields(projectRoot, cwd),
    ...(tabCwd !== undefined ? { tabCwd } : {}),
  };
  store.setBoardStartup(boardId, startup);
  return { ok: true, boardId, startup };
}

export interface ApplyAndBindStartupLayoutInput {
  boardId: BoardId;
  /** 適用するプリセット名 */
  preset: string;
  /**
   * presetの解決元（プロジェクトローカル）を探す起点ディレクトリ。
   * グローバル設定由来のpresetならタブのcwdの基準としても記録される（PersistedBoardStartup.cwd）
   */
  cwd?: string;
  trust?: boolean;
}

/** GUIがサーバーへ`applyAndBindStartupLayout`を頼む呼び出しの名前 */
export const APPLY_STARTUP_LAYOUT = "layout.applyStartup";

/** 制御チャネルで届いた`ApplyAndBindStartupLayoutInput`を読む。形が違えばnull */
export function applyAndBindStartupLayoutInputOf(
  params: unknown,
): ApplyAndBindStartupLayoutInput | null {
  if (typeof params !== "object" || params === null) return null;
  const p = params as Record<string, unknown>;
  if (typeof p["boardId"] !== "string" || typeof p["preset"] !== "string") return null;
  if (p["cwd"] !== undefined && typeof p["cwd"] !== "string") return null;
  if (p["trust"] !== undefined && typeof p["trust"] !== "boolean") return null;
  return {
    boardId: p["boardId"],
    preset: p["preset"],
    ...(p["cwd"] !== undefined ? { cwd: p["cwd"] } : {}),
    ...(p["trust"] !== undefined ? { trust: p["trust"] } : {}),
  };
}

export type ApplyAndBindStartupLayoutResult =
  | { ok: true; boardId: BoardId; startup: PersistedBoardStartup }
  | { ok: false; error: string; needsTrust?: BoardStartupTrustRequest };

/**
 * プリセットをBoardへ今すぐ適用し、同じプリセットを起動時レイアウトとしても紐づける
 * （CLIの`layout apply <name> --replace --startup --board <id>`と同じ）。
 *
 * サイドバーのメニューから選んだプリセットは、次回起動を待たずその場で見えた方が
 * 「思っていたレイアウトと違う」に早く気づける。適用は既存タブ・PTYを閉じる破壊的操作のため、
 * 呼び出し側で確認を取ってから呼ぶこと
 */
export async function applyAndBindStartupLayout(
  workspaceManager: WorkspaceManager,
  shellProfiles: ShellProfile[],
  source: LayoutSource,
  input: ApplyAndBindStartupLayoutInput,
): Promise<ApplyAndBindStartupLayoutResult> {
  if (!workspaceManager.hasBoard(input.boardId)) {
    return { ok: false, error: `board not found: ${input.boardId}` };
  }
  const resolved = await resolveLayoutPresetByName(input.preset, input.cwd, source);
  if (!resolved) return { ok: false, error: `layout not found: ${input.preset}` };
  const denied = checkLayoutTrust(true, resolved.projectRoot, input.trust, input.preset);
  if (denied) return { ok: false, ...denied };

  const applied =
    resolved.kind === "builtin"
      ? applyBuiltinLayout(workspaceManager, resolved.name, input.boardId)
      : applyLayoutPreset(
          workspaceManager,
          shellProfiles,
          resolved.preset,
          "replace",
          input.boardId,
          {
            ...(input.cwd !== undefined ? { invocationCwd: input.cwd } : {}),
            ...(resolved.projectRoot ? { projectRoot: resolved.projectRoot } : {}),
          },
        );
  if (!applied.ok) return { ok: false, error: applied.error };

  const startup: PersistedBoardStartup = {
    preset: input.preset,
    restoreMode: "layout",
    ...startupCwdFields(resolved.projectRoot, input.cwd),
  };
  workspaceManager.setBoardStartup(applied.boardId, startup);
  return { ok: true, boardId: applied.boardId, startup };
}

/** applyStartupLayoutsが適用に失敗したときに、利用者へ知らせる内容 */
export interface StartupLayoutError {
  title: string;
  body: string;
}

/**
 * 起動時レイアウト。restoreMode: "layout"のBoardは、保存した骨格ではなく
 * layoutsプリセットで組み直す（タブのcommandも再実行される）。該当Boardは
 * workspace-manager側で骨格を復元せず単一タブの状態で作られているので、ここで組み立てる。
 * プリセットが見つからない場合は単一タブのまま残し、onErrorで知らせる。
 *
 * 設定の読み込みが済み、タブのPTYがまだ起動していない間に呼ぶこと。
 *
 * projectRootが紐づいているBoardは、グローバル設定ではなくそのプロジェクトの
 * .niwaterm/config.tsから引く。起動時にはcwdが無いため探索は一切行わず、
 * 紐づけを作った時点で記録した解決元をそのまま読む。タブのcwdの基準も同じ理由で
 * 紐づけ時に記録したもの（tabCwd、無ければprojectRoot、無ければcwd）を使う
 */
export async function applyStartupLayouts(
  workspaceManager: WorkspaceManager,
  shellProfiles: ShellProfile[],
  source: LayoutSource,
  resumeAllow: readonly string[],
  onError: (error: StartupLayoutError) => void,
): Promise<void> {
  for (const board of workspaceManager.listStartupLayoutBoards()) {
    const { boardId, preset, projectRoot, cwd, tabCwd } = board;
    const layoutPreset = projectRoot
      ? (await source.loadProjectLayouts(projectRoot))[preset]
      : source.global[preset];
    let result: ApplyLayoutResult;
    if (layoutPreset) {
      result = applyLayoutPreset(
        workspaceManager,
        shellProfiles,
        layoutPreset,
        "replace",
        boardId,
        {
          ...(projectRoot ? { projectRoot } : {}),
          ...(cwd !== undefined ? { invocationCwd: cwd } : {}),
          ...(tabCwd !== undefined ? { tabBaseCwd: tabCwd } : {}),
          resume: {
            commands: board.resumeCommands,
            override: board.resumeOverride,
            allow: resumeAllow,
          },
        },
      );
    } else if (!projectRoot && isBuiltinLayoutName(preset)) {
      // ビルトインは同名のユーザー定義プリセットが無いときだけ効く（resolveLayoutPresetByNameと同じ優先順位）
      result = applyBuiltinLayout(workspaceManager, preset, boardId);
    } else {
      const from = projectRoot ? `${projectRoot}の.niwaterm/config.ts` : "設定";
      onError({
        title: "起動時レイアウトを適用できません",
        body: `Board ${boardId}に紐づくレイアウトプリセット "${preset}" が${from}に見つかりません`,
      });
      continue;
    }
    if (!result.ok) {
      onError({
        title: "起動時レイアウトの適用に失敗しました",
        body: `${preset}: ${result.error}`,
      });
    }
  }
}
