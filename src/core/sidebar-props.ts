import {
  defaultSidebarConfig,
  formatSidebarBoardStatusSource,
  type ResolvedBoardPhase,
  type ResolvedSidebarBoardStatusItem,
  resolveBoardPhase,
} from "@niwaterm/config";
import type { BoardRestoreMode } from "./persistence";
import { findNode, listLeaves, type TabId } from "./tile-layout";
import type { BoardId } from "./workspace";
import type { BoardStatusEntry, WorkspaceId, WorkspaceListEntry } from "./workspace-manager";

export type AgentStatus = "idle" | "working" | "blocked";

const KNOWN_AGENT_STATUSES: readonly AgentStatus[] = ["idle", "working", "blocked"];

export interface SidebarBoardAgentInfo {
  agent: string;
  status: AgentStatus;
  statusText: string | null;
}

export interface SidebarBoardStartupInfo {
  preset: string;
  restoreMode: BoardRestoreMode;
  /** プロジェクトローカル由来ならそのルート。グローバル設定由来ならnull（trust確認の要否判定に使う） */
  projectRoot: string | null;
}

export interface SidebarBoardItem {
  boardId: BoardId;
  label: string;
  /** フォーカス中のワークスペースで選ばれているBoardか（ウィンドウ全体で1つだけ） */
  active: boolean;
  /** フォーカスしていないワークスペースで選ばれているBoardか（そのワークスペースへ切り替えると出てくる） */
  lastOpened: boolean;
  /** ステータスライン（Board名の下の行）に出す行。sidebar.boardStatusに並べた順 */
  statusItems: SidebarBoardStatusLine[];
  agent: SidebarBoardAgentInfo | null;
  /** フォーカス中タイルがズーム表示中か（toggle-zoom）。Board内のどのタイルかは問わず、見た目上は1行のBoardが対象 */
  zoomed: boolean;
  /** Board内のいずれかのタブでベルが鳴ったまま未読か */
  bell: boolean;
  /** 紐づくレイアウトプリセットと起動時の組み直し方。未設定はnull */
  startup: SidebarBoardStartupInfo | null;
  /** 紐づくgitワークツリーの絶対パス。未設定はnull */
  worktreePath: string | null;
  /** 紐づけ先のディレクトリが見つからないか（紐づけが無いBoardは常にfalse） */
  worktreeMissing: boolean;
  /** ユーザーが付けた作業フェーズ。未設定はnull */
  phase: SidebarBoardPhaseItem | null;
  /** 実行中だったコマンドを起動時に再実行するかの手動の切り替え。nullは設定に従う */
  resume: boolean | null;
}

/** Board行に出す作業フェーズのバッジ。候補に無い文字列はlabel=値そのもの・color=nullで出る */
export interface SidebarBoardPhaseItem {
  /** Boardに保存されている値（board.phasesのidか任意の文字列） */
  value: string;
  label: string;
  /** 候補で指定された配色。未指定はnull（表示側の既定色） */
  color: string | null;
}

/** 値の前に出すラベルと文字色。設定（sidebar.boardStatus）の要素ごとの指定 */
interface SidebarBoardStatusLineStyle {
  /** 出どころの文字列表現（`builtin:branch`・`tab-var:ticket`）。Reactのkeyに使う */
  id: string;
  /** 未指定はnull（ビルトインの既定ラベルか、ラベル無し） */
  prefix: string | null;
  /** 未指定はnull（表示側の既定色） */
  color: string | null;
}

/**
 * Board行のステータスラインに出す1行。sidebar.boardStatusに並べた順で入る。
 * 出す値が無い項目（フェーズ未設定・タブ変数が空）は行自体が作られない
 */
export type SidebarBoardStatusLine =
  | { kind: "phase"; id: string; phase: SidebarBoardPhaseItem }
  | (SidebarBoardStatusLineStyle & { kind: "agent"; agent: SidebarBoardAgentInfo })
  | (SidebarBoardStatusLineStyle & { kind: "text"; value: string });

export interface SidebarPopupItem {
  tabId: TabId;
  visible: boolean;
  label: string;
}

export interface SidebarWorkspaceItem {
  workspaceId: WorkspaceId;
  label: string;
  active: boolean;
  boards: SidebarBoardItem[];
  popup: SidebarPopupItem | null;
}

/** 折りたたんだワークスペースの見出しに残す、中のBoardの状態の要約 */
export interface SidebarWorkspaceSummary {
  /** エージェントが応答待ちのBoardの数 */
  blocked: number;
  /** エージェントが作業中のBoardの数 */
  working: number;
  /** 未読のベルがあるBoardがあるか */
  bell: boolean;
}

/** 折りたたんでBoardの行を隠しても、呼ばれていることに気付けるよう見出しへ出す要約 */
export function summarizeWorkspace(workspace: SidebarWorkspaceItem): SidebarWorkspaceSummary {
  const boards = workspace.boards;
  return {
    blocked: boards.filter((b) => b.agent?.status === "blocked").length,
    working: boards.filter((b) => b.agent?.status === "working").length,
    bell: boards.some((b) => b.bell),
  };
}

/** ドラッグ中の行を、ドロップ先の行の手前へ入れるか後ろへ入れるか */
export type SidebarDropPosition = "before" | "after";

/**
 * サイドバーのD&Dによる並び替えの移動先index（0始まり、bun側のmoveWorkspace/moveBoardへ渡す値）。
 * overIndexの手前/後ろへ挿入した結果の位置を、ドラッグ元を取り除いた後のindexとして返す。
 * 並びが変わらない組み合わせ（自分自身の手前・後ろへのドロップ）はnull。
 * ワークスペースの並びとワークスペース内のBoardの並びで同じ計算を使う
 */
export function sidebarDropIndex(
  fromIndex: number,
  overIndex: number,
  position: SidebarDropPosition,
): number | null {
  const insertAt = position === "before" ? overIndex : overIndex + 1;
  const toIndex = insertAt > fromIndex ? insertAt - 1 : insertAt;
  return toIndex === fromIndex ? null : toIndex;
}

/** 未知の値・未設定はidleへフォールバックする（表示側で例外を出さないための安全側デフォルト） */
function normalizeAgentStatus(raw: string | undefined): AgentStatus {
  return (KNOWN_AGENT_STATUSES as readonly string[]).includes(raw ?? "")
    ? (raw as AgentStatus)
    : "idle";
}

/** working/blocked状態のバッジラベル。idleは特筆すべき状態ではないためバッジを出さずnullを返す */
export function agentStatusBadgeLabel(status: AgentStatus): string | null {
  switch (status) {
    case "working":
      return "作業中";
    case "blocked":
      return "応答待ち";
    case "idle":
      return null;
  }
}

/** Board行のツールチップ・起動時レイアウトのアイコンの説明。`niwa list`の[startup:]/[preset:]表示と対応させる */
export function boardStartupLabel(startup: SidebarBoardStartupInfo): string {
  return startup.restoreMode === "layout"
    ? `起動時レイアウト: ${startup.preset}`
    : `プリセット: ${startup.preset}（起動時は骨格を復元）`;
}

const AGENT_STATUS_LABELS: Record<AgentStatus, string> = {
  idle: "待機中",
  working: "作業中",
  blocked: "入力待ち",
};

/** Board行のツールチップの1行。`kind`で描く側がアイコンを選ぶ */
export interface SidebarBoardStateRow {
  kind: "phase" | "agent" | "bell" | "zoomed" | "startup" | "worktree";
  text: string;
}

/** Board行のツールチップに1行ずつ並べる状態。何も無ければ空配列（ツールチップを出さない） */
export function boardStateRows(board: SidebarBoardItem): SidebarBoardStateRow[] {
  const rows: SidebarBoardStateRow[] = [];
  if (board.phase) rows.push({ kind: "phase", text: `フェーズ: ${board.phase.label}` });
  if (board.agent) {
    rows.push({
      kind: "agent",
      text: `${board.agent.agent}: ${AGENT_STATUS_LABELS[board.agent.status]}`,
    });
  }
  if (board.bell) rows.push({ kind: "bell", text: "ベル" });
  if (board.zoomed) rows.push({ kind: "zoomed", text: "ズーム中" });
  if (board.startup) rows.push({ kind: "startup", text: boardStartupLabel(board.startup) });
  if (board.worktreeMissing) {
    rows.push({ kind: "worktree", text: `ワークツリーが見つかりません: ${board.worktreePath}` });
  }
  return rows;
}

/**
 * Boardの状態表示（変数・ステータスライン）に使う代表タブ。フォーカス中タイルのアクティブタブを使う
 * （ユーザーが今そのBoardで見ているタブの状態が、サイドバーの一覧でも最も自然に対応するため）。
 * フォーカス中タイルが見つからない・leafでない場合は代表タブなしとして扱う
 */
function findRepresentativeTabId(board: BoardStatusEntry): TabId | null {
  const node = findNode(board.layout, board.focusedTileId);
  return node && node.kind === "leaf" ? node.activeTabId : null;
}

/** 目立つ状態ほど大きい。同一Board内に複数エージェントがいる場合の採用順に使う */
const AGENT_STATUS_PRIORITY: Record<AgentStatus, number> = {
  blocked: 2,
  working: 1,
  idle: 0,
};

function toAgentInfo(vars: Record<string, string> | undefined): SidebarBoardAgentInfo | null {
  const agentName = vars?.["agent"] || null;
  if (!agentName) return null;
  return {
    agent: agentName,
    status: normalizeAgentStatus(vars?.["agent_status"]),
    statusText: vars?.["agent_status_text"] || null,
  };
}

/**
 * Board行に出すエージェント状態。Board内の全タブ（全タイル・非アクティブタブを含む）を走査し、
 * blocked > working > idle の順で最も目立つものを1つ選ぶ。
 * Board行は1行という設計（ADR 0006）を保ったまま、フォーカスしていないタイル・タブで
 * 動くエージェントの「応答待ち」を取りこぼさないようにするため。
 * 同順位なら代表タブを優先し、それも無ければレイアウト上の出現順で先勝ちにする（表示のちらつき防止）。
 */
function findBoardAgent(
  board: BoardStatusEntry,
  representativeTabId: TabId | null,
): SidebarBoardAgentInfo | null {
  let best: SidebarBoardAgentInfo | null = null;
  let bestPriority = -1;
  for (const leaf of listLeaves(board.layout)) {
    for (const tabId of leaf.tabIds) {
      const agent = toAgentInfo(board.tabVars[tabId]);
      if (!agent) continue;
      const priority = AGENT_STATUS_PRIORITY[agent.status];
      // 同順位で代表タブが後から出てきた場合のみ入れ替える（それ以外の同順位は先勝ち）
      if (priority > bestPriority || (priority === bestPriority && tabId === representativeTabId)) {
        best = agent;
        bestPriority = priority;
      }
    }
  }
  return best;
}

/**
 * Board内のいずれかのタブでベルが鳴ったまま未読か。エージェント状態と同じく、フォーカスしていない
 * タイル・非アクティブタブで鳴ったベルも取りこぼさないよう全タブを見る
 */
function hasUnreadBell(board: BoardStatusEntry): boolean {
  return listLeaves(board.layout).some((leaf) =>
    leaf.tabIds.some((tabId) => Boolean(board.tabVars[tabId]?.["bell"])),
  );
}

/**
 * Board行の表示名。ユーザーが名前を設定していなければ設定（board.naming）による自動名を出す。
 * 自動名すら付けられなかった場合（cwdが分からない等）だけワークスペース内の並び順で連番にする。
 * サイドバー以外（キーバインド・コマンドパレット起点の名前変更ダイアログ）でも同じラベルを出すためexportする
 */
export function boardLabel(board: BoardStatusEntry, index: number): string {
  return board.name || board.autoName || `Board ${index + 1}`;
}

/**
 * ワークスペース行の表示名。boardLabelと同じく、名前未設定なら表示順の連番へフォールバックする。
 * サイドバー以外（移動先ワークスペースのピッカー・確認ダイアログ）でも同じラベルを出すためexportする
 */
export function workspaceLabel(workspace: WorkspaceListEntry, index: number): string {
  return workspace.name || `Workspace ${index + 1}`;
}

/**
 * Boardに保存された文字列を表示用のバッジ情報へ変換する。設定から候補が消えても
 * （あるいは最初からCLIで任意の文字列を入れても）、値そのものをラベルとして出す
 */
function toPhaseItem(
  boardPhases: readonly ResolvedBoardPhase[],
  value: string,
): SidebarBoardPhaseItem {
  const resolved = resolveBoardPhase(boardPhases, value);
  return { value, label: resolved.label, color: resolved.color };
}

/** ビルトインのbranchが読むタブ変数名。シェル統合（contrib/shell-integration）が書き込む */
const BRANCH_TAB_VAR = "branch";

/**
 * Board行のステータスラインに出す行を、設定（sidebar.boardStatus）の並び順で組み立てる。
 * 値が無い項目は行を作らずに詰める（設定に並べてあっても、そのBoardで出すものが無ければ
 * 空行が空くだけのため）
 */
function buildBoardStatusLines(
  items: readonly ResolvedSidebarBoardStatusItem[],
  vars: Record<string, string> | undefined,
  agent: SidebarBoardAgentInfo | null,
  phase: SidebarBoardPhaseItem | null,
): SidebarBoardStatusLine[] {
  const lines: SidebarBoardStatusLine[] = [];
  for (const item of items) {
    const id = formatSidebarBoardStatusSource(item.source);
    if (item.source.kind === "tab-var") {
      const value = vars?.[item.source.name] || "";
      if (value) lines.push({ kind: "text", id, value, prefix: item.prefix, color: item.color });
      continue;
    }
    switch (item.source.id) {
      case "phase":
        if (phase) lines.push({ kind: "phase", id, phase });
        break;
      case "branch": {
        const value = vars?.[BRANCH_TAB_VAR] || "";
        // 既定の接頭辞は"on"（`on main`と読ませる。starshipのgitブランチ表記と同じ形）
        if (value) {
          lines.push({ kind: "text", id, value, prefix: item.prefix ?? "on", color: item.color });
        }
        break;
      }
      case "agent":
        // statusTextが無いエージェントはBoard名の左のドットの色だけで示す
        if (agent?.statusText) {
          lines.push({ kind: "agent", id, agent, prefix: item.prefix, color: item.color });
        }
        break;
    }
  }
  return lines;
}

/**
 * サイドバーへ渡すワークスペース一覧を、ラベル整形とactive判定まで済ませた形で組み立てる（DOM非依存）。
 * サイドバーは全ワークスペースをフラットに列挙する（アクティブワークスペースのみのタイル木とは別）。
 * Tile/Tabはサイドバーに表示しない（ADR 0006。「1つのBoard=1つの独立した作業」という
 * 単位で捉え、Tile分割はBoard内部の詳細として畳む）。ブランチ・エージェント状態はタブ変数を
 * Boardの状態表示として流用し、Board専用の変数ストアは新設しない
 * （ブランチは代表タブのみ、エージェント状態はBoard内の全タブから選ぶ。findBoardAgent参照）。
 * ポップアップはWorkspace直下の状態（ADR 0005・ADR 0006）でBoardをまたいでも共有されるため、
 * entry.popupを直接参照する（専用のリネームUIも無いためラベルは固定文言）
 */
export function buildSidebarWorkspaceItems(
  workspaces: WorkspaceListEntry[],
  currentActiveWorkspaceId: WorkspaceId | null,
  boardPhases: readonly ResolvedBoardPhase[] = [],
  boardStatus: readonly ResolvedSidebarBoardStatusItem[] = defaultSidebarConfig.boardStatus,
): SidebarWorkspaceItem[] {
  return workspaces.map((entry, workspaceIndex) => ({
    workspaceId: entry.workspaceId,
    label: workspaceLabel(entry, workspaceIndex),
    active: entry.workspaceId === currentActiveWorkspaceId,
    popup: entry.popup
      ? {
          tabId: entry.popup.tabId,
          visible: entry.popup.visible,
          label: "Popup",
        }
      : null,
    boards: entry.boards.map((board, boardIndex) => {
      const representativeTabId = findRepresentativeTabId(board);
      const vars = representativeTabId ? board.tabVars[representativeTabId] : undefined;
      // タブ変数（ブランチ等）は「今そのBoardで見ているタブ」の値が自然なので代表タブのみを見る。
      // エージェント状態はBoard内の全タブから拾う（findBoardAgentのコメント参照）
      const agent = findBoardAgent(board, representativeTabId);
      const phase = board.phase === null ? null : toPhaseItem(boardPhases, board.phase);
      return {
        boardId: board.boardId,
        label: boardLabel(board, boardIndex),
        active: entry.workspaceId === currentActiveWorkspaceId && board.active,
        lastOpened: entry.workspaceId !== currentActiveWorkspaceId && board.active,
        statusItems: buildBoardStatusLines(boardStatus, vars, agent, phase),
        agent,
        zoomed: board.zoomedTileId !== null,
        bell: hasUnreadBell(board),
        startup: board.startup
          ? {
              preset: board.startup.preset,
              restoreMode: board.startup.restoreMode,
              projectRoot: board.startup.projectRoot ?? null,
            }
          : null,
        worktreePath: board.worktreePath,
        worktreeMissing: board.worktreeMissing,
        phase,
        resume: board.resume,
      };
    }),
  }));
}
