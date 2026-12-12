// キーバインドのコマンド（TileCommand）をWorkspaceManagerなどへの操作にする。
// 対象はElectrobun版と同じく、フォーカス中のタイル・そのアクティブなタブ・アクティブなBoard・ワークスペース。

import { DEFAULT_RESIZE_AMOUNT } from "../../../src/core/niwa-api";
import type { TileCommand } from "../../../src/core/tile-keybindings";
import type { WorkspaceManager } from "../../../src/core/workspace-manager";

export interface CommandTarget {
  manager: WorkspaceManager;
  increaseFontSize(): void;
  decreaseFontSize(): void;
  resetFontSize(): void;
  /** `niwa.keybind`に渡した関数を呼ぶ */
  runKeybindHandler(id: string): Promise<void>;
  /** タブ`tabId`で選択中の文字。選択が無ければnull */
  selectedText(tabId: string): string | null;
  /** タブ`tabId`の画面の行数（ページ送りの幅）。分からなければnull */
  visibleRows(tabId: string): number | null;
  readClipboard(): Promise<string>;
  writeClipboard(text: string): void;
  log(message: string): void;
}

/** 一覧`ids`で`current`から`delta`だけ進めた先（端は巡回する）。進めた先が無ければnull */
function cycled<T>(ids: readonly T[], current: T | null, delta: number): T | null {
  if (current === null || ids.length < 2) return null;
  const index = ids.indexOf(current);
  if (index === -1) return null;
  return ids[(index + delta + ids.length) % ids.length] ?? null;
}

/** 画面の行数が分からないときのページ送りの行数（端末の既定の高さ） */
const DEFAULT_PAGE_LINES = 24;

/** コマンドを実行する。まだ無い機能のコマンドは知らせるだけにする */
export function runTileCommand(command: TileCommand, target: CommandTarget): void {
  const { manager } = target;
  const state = manager.snapshot();
  const workspace = state.workspace;

  switch (command.type) {
    case "increaseFontSize":
      target.increaseFontSize();
      return;
    case "decreaseFontSize":
      target.decreaseFontSize();
      return;
    case "resetFontSize":
      target.resetFontSize();
      return;
    case "custom":
      target.runKeybindHandler(command.handlerId).catch((err: unknown) => {
        target.log(`キーバインドの関数が失敗しました: ${String(err)}`);
      });
      return;
    case "newWorkspace":
      manager.newWorkspace();
      return;
    case "switchWorkspace": {
      const next = cycled(state.workspaceIds, state.activeWorkspaceId, command.delta);
      if (next !== null) manager.switchWorkspace(next);
      return;
    }
    case "moveWorkspace":
      manager.moveWorkspaceBy(state.activeWorkspaceId, command.delta);
      return;
    case "newBoard":
      manager.newBoard(state.activeWorkspaceId);
      return;
    case "switchBoard": {
      const next = cycled(workspace.boardIds, workspace.activeBoardId, command.delta);
      if (next !== null) manager.switchBoard(next);
      return;
    }
    case "moveBoard":
      if (workspace.activeBoardId !== null) {
        manager.moveBoardBy(workspace.activeBoardId, command.delta);
      }
      return;
    case "focus":
      manager.focusDirection(command.direction);
      return;
    default:
      break;
  }

  const tileId = manager.getFocusedTileId();
  if (tileId === null) return;
  const tabId = manager.getActiveTabId(tileId);

  switch (command.type) {
    case "split":
      manager.splitTile(tileId, command.orientation);
      return;
    case "close":
      if (tabId !== null) manager.closeTab(tileId, tabId);
      return;
    case "resize":
      manager.resizeTileInDirection(tileId, command.direction, DEFAULT_RESIZE_AMOUNT);
      return;
    case "toggleZoom":
      manager.toggleZoomTile(tileId);
      return;
    case "newTab":
      manager.newTab(tileId);
      return;
    case "cycleTab":
      manager.cycleTab(tileId, command.delta);
      return;
    case "copySelection": {
      const text = tabId === null ? null : target.selectedText(tabId);
      if (text) target.writeClipboard(text);
      return;
    }
    case "pasteClipboard":
      if (tabId === null) return;
      target.readClipboard().then(
        (text) => {
          if (text) manager.handlePaste(tabId, text);
        },
        (err: unknown) => target.log(`クリップボードを読めませんでした: ${String(err)}`),
      );
      return;
    case "scrollPage": {
      if (tabId === null) return;
      const rows = target.visibleRows(tabId) ?? DEFAULT_PAGE_LINES;
      manager.handleScroll(tabId, command.direction === "up" ? -rows : rows);
      return;
    }
    case "scrollToEdge":
      if (tabId === null) return;
      if (command.edge === "top") manager.handleScrollToTop(tabId);
      else manager.handleScrollToBottom(tabId);
      return;
    case "jumpPrompt":
      if (tabId !== null) manager.handleJumpPrompt(tabId, command.direction);
      return;
    default:
      // 確認ダイアログ・入力欄・サイドバー・ポップアップなど、画面の部品がまだ無いもの
      target.log(`キーバインドの${command.type}はまだ使えません`);
  }
}
