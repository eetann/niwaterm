// キーバインドのコマンド（TileCommand）をWorkspaceManagerなどへの操作にする。
// 対象はフォーカス中のタイル・そのアクティブなタブ・アクティブなBoard・ワークスペース。

import { focusBrowserUrl } from "../browser/BrowserToolbar";
import { reloadBrowserTab } from "../browser/browser-bridge";
import { DEFAULT_RESIZE_AMOUNT } from "../../../packages/core/niwa-api";
import type { StatusBarOps } from "../../../packages/core/ipc-handler";
import type { UiRequest } from "../layout/BoardDialogs";
import type { SidebarState } from "../ui/sidebar-state";
import type { TileCommand } from "../../../packages/core/tile-keybindings";
import type { GuiWorkspaceManager } from "../layout/gui-manager";

export interface CommandTarget {
  manager: GuiWorkspaceManager;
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
  /** 破壊的な操作の前に確かめる。続けてよければtrue */
  confirm(title: string, description: string): Promise<boolean>;
  /** アプリを終える（状態を保存してから） */
  quit(): void;
  /** フォーカス中のウィンドウに入力欄・候補の一覧・コマンドパレットを開く */
  openUi(request: UiRequest): void;
  /** タイル・タブ・サイドバーの行へラベルを出し、打ったラベルの先へジャンプする */
  jumpHint(): void;
  /** 設定ファイルを今すぐ読み直す */
  reloadConfig(): void;
  /** 確かめてから、別のPC・スマホから繋げるようtailnetで待ち受ける */
  openRemoteAccess(): void;
  /** tailnetでの待ち受けをやめる */
  closeRemoteAccess(): void;
  /** ログインしたときにサーバーを起動するよう登録する・外す */
  setServerAutostart(enabled: boolean): void;
  /** 新しいウィンドウを開く */
  newWindow(): void;
  /** フォーカス中のウィンドウを閉じる（メインウィンドウならアプリを終える） */
  closeWindow(): void;
  /** new-browser-tabで開くURL（設定のbrowser.defaultUrl） */
  browserDefaultUrl(): string;
  /** new-custom-view-tabで開く、先頭のカスタムビューのURL。無ければnull */
  firstCustomViewUrl(): string | null;
  /** toggle-status-bar・refresh-status-bar */
  statusBar: StatusBarOps;
  /** toggle-sidebar・next/prev-sidebar-view・show-sidebar-view */
  sidebar: SidebarState;
  log(message: string): void;
}

/** 一覧`ids`で`current`から`delta`だけ進めた先（端は巡回する）。進めた先が無ければnull */
function cycled<T>(ids: readonly T[], current: T | null, delta: number): T | null {
  if (current === null || ids.length < 2) return null;
  const index = ids.indexOf(current);
  if (index === -1) return null;
  return ids[(index + delta + ids.length) % ids.length] ?? null;
}

/** 失敗した操作をログに出す */
function report(target: CommandTarget, result: { ok: true } | { ok: false; error: string }): void {
  if (!result.ok) target.log(result.error);
}

/** 確かめてから`action`を行う */
function afterConfirm(
  target: CommandTarget,
  title: string,
  description: string,
  action: () => void,
): void {
  target.confirm(title, description).then(
    (ok) => {
      if (ok) action();
    },
    (err: unknown) => target.log(`確認ダイアログを出せませんでした: ${String(err)}`),
  );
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
    case "closeBoard": {
      const boardId = workspace.activeBoardId;
      if (boardId === null) return;
      // 最後のワークスペースの最後のBoardは閉じない（閉じるとアプリが終わる）
      if (workspace.boardIds.length === 1 && state.workspaceIds.length === 1) return;
      const name = workspace.boards.find((b) => b.boardId === boardId)?.name ?? boardId;
      afterConfirm(
        target,
        `Board「${name}」を削除しますか？`,
        "実行中のプロセスは強制終了されます。",
        () => manager.closeBoard(boardId),
      );
      return;
    }
    case "closeWorkspace": {
      if (state.workspaceIds.length === 1) return;
      const workspaceId = state.activeWorkspaceId;
      const name = state.workspaces.find((w) => w.workspaceId === workspaceId)?.name ?? workspaceId;
      afterConfirm(
        target,
        `ワークスペース「${name}」を削除しますか？`,
        "中のBoardごと閉じられ、実行中のプロセスは強制終了されます。",
        () => manager.closeWorkspace(workspaceId),
      );
      return;
    }
    case "quitApp":
      afterConfirm(
        target,
        "niwatermを終了しますか？",
        "すべてのウィンドウが閉じ、実行中のプロセスは強制終了されます。",
        () => target.quit(),
      );
      return;
    case "moveBoard":
      if (workspace.activeBoardId !== null) {
        manager.moveBoardBy(workspace.activeBoardId, command.delta);
      }
      return;
    case "focus":
      manager.focusDirection(command.direction);
      return;
    case "togglePopup":
      if (workspace.popup) manager.togglePopupVisibility();
      else manager.openPopup();
      return;
    case "toggleSidebar":
      target.sidebar.toggle();
      return;
    case "cycleSidebarView":
      target.sidebar.cycle(command.delta);
      return;
    case "showSidebarView":
      target.sidebar.show(command.viewId);
      return;
    case "toggleStatusBar":
      report(target, target.statusBar.toggle(undefined));
      return;
    case "refreshStatusBar":
      report(target, target.statusBar.refresh(undefined));
      return;
    case "promotePopup":
      manager.promotePopup();
      return;
    case "commandPalette":
      target.openUi({ kind: "commandPalette" });
      return;
    case "renameWorkspace":
      target.openUi({ kind: "rename", target: "workspace", id: state.activeWorkspaceId });
      return;
    case "newWindow":
      target.newWindow();
      return;
    case "reloadConfig":
      target.reloadConfig();
      return;
    case "showConfig":
      target.openUi({ kind: "showConfig" });
      return;
    case "openRemoteAccess":
      target.openRemoteAccess();
      return;
    case "closeRemoteAccess":
      target.closeRemoteAccess();
      return;
    case "setServerAutostart":
      target.setServerAutostart(command.enabled);
      return;
    // 検索して選ぶパレットからは誤爆しやすいので、OSの閉じるボタンと違い確かめる
    case "closeWindow":
      afterConfirm(
        target,
        "このウィンドウを閉じますか？",
        "ウィンドウ内で実行中のプロセスは強制終了されます。",
        () => target.closeWindow(),
      );
      return;
    default:
      break;
  }

  // ここから先はアクティブなBoardが対象
  const boardId = workspace.activeBoardId;
  switch (command.type) {
    case "renameBoard":
      if (boardId !== null) target.openUi({ kind: "rename", target: "board", id: boardId });
      return;
    case "pickBoardPhase":
      if (boardId !== null) target.openUi({ kind: "pickBoardPhase", boardId });
      return;
    case "setBoardPhase":
      if (boardId !== null) manager.setBoardPhase(boardId, command.phase);
      return;
    case "clearBoardPhase":
      if (boardId !== null) manager.setBoardPhase(boardId, null);
      return;
    // 今のレイアウトはそのまま残り、次回の起動で保存した骨格を戻すだけなので確かめない
    case "clearBoardStartup":
      if (boardId !== null) manager.setBoardStartup(boardId, null);
      return;
    case "moveBoardToWorkspace":
      if (boardId !== null) target.openUi({ kind: "moveBoardToWorkspace", boardId });
      return;
    case "setBoardWorktree":
      if (boardId !== null) target.openUi({ kind: "setBoardWorktree", boardId });
      return;
    default:
      break;
  }

  const tileId = manager.getFocusedTileId();
  if (tileId === null) return;
  // ポップアップを出している間は、コピー・貼り付け・スクロールの対象はポップアップのタブ
  const popup = workspace.popup?.visible ? workspace.popup : null;
  const tabId = popup?.tabId ?? manager.getActiveTabId(tileId);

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
    case "restartTab":
      if (tabId === null) return;
      afterConfirm(target, "タブを再起動しますか？", "実行中のプロセスは強制終了されます。", () =>
        manager.respawnTab(tabId),
      );
      return;
    case "renameTab":
      if (tabId !== null) target.openUi({ kind: "rename", target: "tab", id: tabId });
      return;
    case "newBrowserTab":
      manager.newBrowserTab(tileId, target.browserDefaultUrl());
      return;
    case "newCustomViewTab": {
      const url = target.firstCustomViewUrl();
      if (url === null) target.log("customViewsが設定されていません");
      else manager.newBrowserTab(tileId, url);
      return;
    }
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
    case "jumpHint":
      target.jumpHint();
      return;
    case "jumpPrompt":
      if (tabId !== null) manager.handleJumpPrompt(tabId, command.direction);
      return;
    case "copyMode":
      if (tabId !== null) manager.enterCopyMode(tabId);
      return;
    case "focusUrlBar":
      if (tabId !== null && !focusBrowserUrl(tabId)) target.log("ブラウザタブではありません");
      return;
    case "reloadBrowserTab":
      if (tabId !== null && !reloadBrowserTab(tabId, command.hard)) {
        target.log("ブラウザタブではありません");
      }
      return;
    default: {
      // 新しいコマンドを足して、ここで扱い忘れたら型エラーにする
      const unhandled: never = command;
      target.log(`キーバインドの${String((unhandled as { type?: unknown }).type)}は使えません`);
    }
  }
}
