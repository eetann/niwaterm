// 設定の関数（render・items・run・ハンドラ）へ渡す、タブの状況の組み立て。
import type {
  CommandTemplateContext,
  HoverButtonContext,
  NiwaBellEvent,
  NiwaLinkEvent,
  StatusBarContext,
} from "@niwaterm/config";
import { AGENT_STATUS_TAB_VAR } from "./board";
import { listLeaves, type TabId } from "./tile-layout";
import type { WindowId } from "./window-manager";
import type { AppRenderState, WorkspaceManager } from "./workspace-manager";

/** 状況の組み立てが見るWorkspaceManagerの部分 */
export type TabContextSource = Pick<
  WorkspaceManager,
  "listTabVars" | "getTabName" | "getTabVar" | "locateTab" | "isTabVisible" | "getFocusedTileId"
>;

/**
 * ステータスバーのrender・runへ渡す状況。基準はそのウィンドウでフォーカス中のタイルのアクティブタブ。
 * ワークスペース名・Board名の連番へのフォールバックはサイドバー（sidebar-props.tsの
 * workspaceLabel・boardLabel）と揃える
 */
export function statusBarContextOf(windowId: WindowId, snap: AppRenderState): StatusBarContext {
  const workspaceIndex = snap.workspaces.findIndex(
    (entry) => entry.workspaceId === snap.activeWorkspaceId,
  );
  const workspace = snap.workspaces[workspaceIndex];
  const boardIndex = workspace?.boards.findIndex((entry) => entry.active) ?? -1;
  const board = boardIndex >= 0 ? workspace?.boards[boardIndex] : undefined;
  const leaf = board
    ? listLeaves(board.layout).find((entry) => entry.id === board.focusedTileId)
    : undefined;
  const tabId = leaf?.activeTabId ?? null;
  const vars = (tabId !== null ? board?.tabVars[tabId] : undefined) ?? {};
  return {
    windowId,
    workspaceId: snap.activeWorkspaceId,
    workspaceName: workspace?.name || `Workspace ${workspaceIndex + 1}`,
    boardId: board?.boardId ?? null,
    boardName: board ? board.name || board.autoName || `Board ${boardIndex + 1}` : null,
    tabId,
    cwd: vars["cwd"],
    vars,
    tabName: tabId !== null ? board?.tabNames[tabId] : undefined,
  };
}

/**
 * ホバーボタンのshow・itemsへ渡すタブの状況を組み立てる。cwdはOSC7報告をそのまま
 * タブ変数の"cwd"へ入れているので、varsから引けばよい（selectionMenuと同じ引き方）
 */
export function hoverButtonContextOf(source: TabContextSource, tabId: TabId): HoverButtonContext {
  const vars = source.listTabVars(tabId) ?? {};
  return {
    tabId,
    cwd: vars["cwd"],
    vars,
    tabName: source.getTabName(tabId) ?? undefined,
  };
}

/** コマンドテンプレートの関数へ渡す状況。タブが無ければ空 */
export function commandTemplateContextOf(
  source: TabContextSource,
  tabId: TabId | null,
): CommandTemplateContext {
  if (tabId === null) return { tabId: undefined, cwd: undefined, vars: {} };
  const vars = source.listTabVars(tabId) ?? {};
  return { tabId, cwd: vars["cwd"], vars };
}

/**
 * ベルのハンドラへ渡すイベント。タブが無ければnull。windowFocusedはベルを鳴らしたタブが載っている
 * ウィンドウのフォーカス状態で、別ウィンドウを見ている間のベルは「手が離れている」扱いになる
 */
export function bellEventOf(
  source: TabContextSource,
  tabId: TabId,
  windowFocused: boolean,
): NiwaBellEvent | null {
  const location = source.locateTab(tabId);
  if (!location) return null;
  const agentStatus = source.getTabVar(tabId, AGENT_STATUS_TAB_VAR);
  return {
    tabId,
    tabName: source.getTabName(tabId),
    tileId: location.tileId,
    boardId: location.boardId,
    workspaceId: location.workspaceId,
    windowFocused,
    visible: source.isTabVisible(tabId),
    agentStatus: agentStatus.found ? agentStatus.value : null,
  };
}

/**
 * タブのあるタイルのid。ポップアップのタブはタイルに属さず所在を引けないため、フォーカス中の
 * タイルで代える（タイルが1つも無ければ空文字列）
 */
export function tileIdForTabOrFocused(source: TabContextSource, tabId: TabId): string {
  return source.locateTab(tabId)?.tileId ?? source.getFocusedTileId() ?? "";
}

/** リンクのハンドラへ渡すイベント */
export function linkEventOf(
  source: TabContextSource,
  tabId: TabId,
  url: string,
  text: string,
): NiwaLinkEvent {
  const cwd = source.getTabVar(tabId, "cwd");
  return {
    url,
    text,
    tabId,
    // タイルが1つも無いと空文字列になり、既定の処理はブラウザタブを作れず外部ブラウザへ倒れる
    tileId: tileIdForTabOrFocused(source, tabId),
    cwd: cwd.found ? cwd.value : undefined,
  };
}
