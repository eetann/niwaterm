// サーバーが持つワークスペースのモデル（Window・Workspace・Board・Tile・Tab）。コアのWindowManagerを
// サーバーの端末セッションで組み立て、状態を状態ディレクトリへ保存・復元する。
//
// クライアントへは、変化をまとめて`onChanged`で知らせ、`snapshot`で今の状態を渡す。描画のための計算
// （サイドバー・ステータスバーの組み立てなど）はクライアントが行う。

import { resolveBoardNewTabCwd } from "../../../packages/core/board-worktree";
import type { PopupCaptureFiles } from "../../../packages/core/popup";
import {
  type ResolvedConfig,
  resolveBoard,
  resolveResume,
  resolveShell,
  resolveTerminal,
  resolveWorkspaceDefaultCwd,
} from "../../../packages/core/config-resolve";
import { createDirExistenceCache } from "../../../packages/core/dir-existence";
import type { ModelSnapshot } from "../../../packages/core/remote-model";
import type { HostPlatform } from "../../../packages/core/host-platform";
import { decideResumeCommand, isBoardResumeEnabled } from "../../../packages/core/resume-command";
import {
  createStateSaver,
  type LoadResult,
  loadPersistedState,
  type StateFiles,
} from "../../../packages/core/state-files";
import type { CreateTerminalSession } from "../../../packages/core/terminal-session";
import type { TabId } from "../../../packages/core/tile-layout";
import { createWindowManager, type WindowId } from "../../../packages/core/window-manager";

export type WindowManager = ReturnType<typeof createWindowManager>;

/** 保存をまとめる間隔。分割の比率のドラッグなどで書き込みが続かないようにする */
const PERSIST_DELAY_MS = 500;

export interface ServerModelOptions {
  createSession: CreateTerminalSession;
  platform: HostPlatform;
  /** 状態ディレクトリのファイル。nullなら保存も復元もしない */
  stateFiles: StateFiles | null;
  /** `popup open --capture-stdout`の受け渡しに使うファイルの置き場。省略時は何もキャプチャしない */
  popupCaptureFiles?: PopupCaptureFiles;
  dirExists(path: string): boolean;
  log(level: "log" | "error", message: string): void;
  /** モデルが変わった。同じ処理の中の変化は1回にまとめる */
  onChanged(): void;
  /** 最後のウィンドウが閉じた */
  onAllClosed(): void;
  /** タブの端末がベルを鳴らした */
  onBell?(tabId: TabId): void;
}

export type { ModelSnapshot };

export interface ModelCall {
  /** 対象のウィンドウ。省略時はidで持ち主のウィンドウへ振り分けるWindowManager */
  window?: WindowId;
  /** WindowManager・WorkspaceManagerの関数の名前 */
  method: string;
  args?: unknown[];
}

export interface ServerModel {
  manager: WindowManager;
  /** 設定を解き直した */
  setConfig(config: ConfiguredValues): void;
  snapshot(): ModelSnapshot;
  /** クライアントからのモデルの操作 */
  call(params: unknown): unknown;
  /** 待っている保存をすぐ書く */
  flush(): void;
}

/** 設定のうち、モデルが使う値 */
export type ConfiguredValues = Pick<
  ResolvedConfig,
  "defaultShell" | "workspaceDefaultCwd" | "board" | "terminal" | "resume"
>;

const DEFAULT_CONFIGURED: ConfiguredValues = {
  defaultShell: resolveShell(null),
  workspaceDefaultCwd: resolveWorkspaceDefaultCwd(null),
  board: resolveBoard(null),
  terminal: resolveTerminal(null),
  resume: resolveResume(null),
};

function parseCall(params: unknown): ModelCall {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw new Error("params must be an object");
  }
  const p = params as Record<string, unknown>;
  if (typeof p["method"] !== "string") throw new Error("method must be a string");
  if (p["window"] !== undefined && typeof p["window"] !== "string") {
    throw new Error("window must be a string");
  }
  if (p["args"] !== undefined && !Array.isArray(p["args"]))
    throw new Error("args must be an array");
  return {
    method: p["method"],
    window: p["window"] as WindowId | undefined,
    args: p["args"] as unknown[] | undefined,
  };
}

export function createServerModel(options: ServerModelOptions): ServerModel {
  let configured = DEFAULT_CONFIGURED;

  const loaded: LoadResult = options.stateFiles
    ? loadPersistedState(options.stateFiles)
    : { kind: "none" };
  if (loaded.kind === "unreadable") {
    options.log("error", `[layout] 前回の状態を読めないため、保存を止めます: ${loaded.reason}`);
  }
  if (loaded.kind === "restored" && loaded.fromBackup) {
    options.log("error", "[layout] 前回の状態が壊れていたため、1つ前の控えから復元しました");
  }
  const save =
    options.stateFiles && loaded.kind !== "unreadable"
      ? createStateSaver(options.stateFiles)
      : null;

  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  function persistNow(): void {
    if (persistTimer !== null) clearTimeout(persistTimer);
    persistTimer = null;
    try {
      // メインウィンドウを閉じた後は、一時ウィンドウの中身で上書きしない
      const state = manager.persistentState();
      if (state) save?.(state);
    } catch (err) {
      options.log("error", `[layout] 状態を保存できませんでした: ${String(err)}`);
    }
  }

  let changeScheduled = false;
  function changed(): void {
    if (save !== null && persistTimer === null) {
      persistTimer = setTimeout(persistNow, PERSIST_DELAY_MS);
    }
    if (changeScheduled) return;
    changeScheduled = true;
    // 出力・操作のたびに呼ばれるので、同じ処理の中の変化は1回の知らせにまとめる
    queueMicrotask(() => {
      changeScheduled = false;
      options.onChanged();
    });
  }

  // 描くたびに問い合わせるので、statは裏で間隔を空けて回す（dir-existence.ts）
  const worktreeExistence = createDirExistenceCache({
    onChange: changed,
    dirExists: async (path) => options.dirExists(path),
  });

  const manager = createWindowManager({
    initialCols: 80,
    initialRows: 24,
    platform: options.platform,
    restoreFrom: loaded.kind === "restored" ? loaded.state : null,
    onDirty: changed,
    onWindowOpened: changed,
    onWindowClosed: changed,
    onAllWindowsClosed: () => {
      persistNow();
      options.onAllClosed();
    },
    createSession: options.createSession,
    ...(options.popupCaptureFiles !== undefined
      ? { popupCaptureFiles: options.popupCaptureFiles }
      : {}),
    getDefaultShell: () => configured.defaultShell,
    getDefaultCwd: () => configured.workspaceDefaultCwd,
    getNewTabCwd: (worktreePath) =>
      resolveBoardNewTabCwd(configured.board.newTabCwd, worktreePath, options.dirExists),
    getBoardNaming: () => configured.board.naming,
    getMaxScrollback: () => configured.terminal.scrollback,
    resolveResumeCommand: (command, override) => {
      if (!isBoardResumeEnabled(override, configured.resume.enabled)) return null;
      const decision = decideResumeCommand(command, configured.resume.allow);
      return decision.ok ? decision.command : null;
    },
    isWorktreeMissing: (worktreePath) => worktreeExistence.isMissing(worktreePath),
    ...(options.onBell !== undefined ? { onBell: options.onBell } : {}),
  });

  return {
    manager,
    setConfig(config) {
      configured = config;
      // 起動済みのタブはスクロールバックの上限を読み直さないため、ここで配って回る
      manager.applyMaxScrollback(config.terminal.scrollback);
      // 自動名は付いた時点の方式で固定されるので、方式を変えた分をここで付け直す
      manager.refreshBoardAutoNames();
      changed();
    },
    snapshot() {
      return {
        focusedWindowId: manager.getFocusedWindowId(),
        windows: manager.listWindows().map(({ windowId }) => ({
          windowId,
          state: manager.snapshotOf(windowId),
        })),
      };
    },
    call(params) {
      const { window, method, args = [] } = parseCall(params);
      const target: object = window === undefined ? manager : manager.managerOf(window);
      const fn = Object.hasOwn(target, method)
        ? (target as Record<string, unknown>)[method]
        : undefined;
      if (typeof fn !== "function") throw new Error(`unknown model method: ${method}`);
      const result: unknown = Reflect.apply(fn, target, args);
      // ベルの印を消す操作のように、描き直しを呼ばない変化もクライアントへ届ける
      changed();
      return result;
    },
    flush: persistNow,
  };
}
