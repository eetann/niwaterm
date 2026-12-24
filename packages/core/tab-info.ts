// `niwa tab show`が返す、1つのタブの所在（ワークスペース・Board・タイル）とそれぞれの名前を組み立てる。

import { listLeaves, type TabId } from "./tile-layout";
import type { WorkspaceListEntry } from "./workspace-manager";

export interface TabInfoItem {
  id: string;
  /** 未設定はnull。Boardは自動名（board.naming）へフォールバックする */
  name: string | null;
}

export interface TabInfo {
  workspace: TabInfoItem;
  /** Boardが1つも無いワークスペースのポップアップではnull */
  board: TabInfoItem | null;
  /** ポップアップのタブはタイル階層に居ないためnull */
  tile: TabInfoItem | null;
  tab: TabInfoItem;
}

/** tabIdの所在を引く。見つからなければnull */
export function describeTab(workspaces: WorkspaceListEntry[], tabId: TabId): TabInfo | null {
  for (const ws of workspaces) {
    const workspace = { id: ws.workspaceId, name: ws.name };
    for (const board of ws.boards) {
      const leaf = listLeaves(board.layout).find((l) => l.tabIds.includes(tabId));
      if (!leaf) continue;
      return {
        workspace,
        board: { id: board.boardId, name: board.name ?? board.autoName },
        tile: { id: leaf.id, name: board.tileNames[leaf.id] ?? null },
        tab: { id: tabId, name: board.tabNames[tabId] ?? null },
      };
    }
    // ポップアップはBoardをまたいで共有される（ADR 0006）ので、今表示しているBoardを所属とみなす。
    // --board等を省略したコマンドをポップアップから叩いた時の対象と揃う
    if (ws.popup?.tabId === tabId) {
      const board = ws.boards.find((b) => b.boardId === ws.activeBoardId);
      return {
        workspace,
        board: board ? { id: board.boardId, name: board.name ?? board.autoName } : null,
        tile: null,
        tab: { id: tabId, name: null },
      };
    }
  }
  return null;
}

/**
 * タブの中身をAIに読ませるための、貼り付ける1行。タブ名・Board名を添えるのは、idが再起動で
 * 振り直されて別のタブを指すようになったとき、貼った側が名前の食い違いで気づけるようにするため。
 * `--tab`を省かないのは、AIが別のタブで動いていると省略時の対象がAI自身のタブになるため。
 * `lines`を省くと見えている範囲だけを読ませる
 */
export function tabSharePrompt(info: TabInfo, lines?: number): string {
  const command = ["niwa", "tab", "capture", "--tab", info.tab.id];
  if (lines !== undefined) command.push("--lines", String(lines));
  const board = info.board?.name ? `Board "${info.board.name}"の` : "";
  return `${board}タブ "${info.tab.name ?? info.tab.id}" を\`${command.join(" ")}\`で見て`;
}
