// アプリのレイアウト（Workspace・Board・Tile・Tab）の状態。モデルはコアのWorkspaceManagerが持ち、
// ここは端末セッションの作り方を渡し、描画に要る形（`LayoutView`）をsignalで配る。

import { signal } from "nsh";
import { platform as nshPlatform } from "process";
import type { HostPlatform } from "../../../src/core/host-platform";
import type { CreateTerminalSession } from "../../../src/core/terminal-session";
import type { TabId, TileId, TileNode } from "../../../src/core/tile-layout";
import {
  createWorkspaceManager,
  type AppRenderState,
  type WorkspaceManager,
} from "../../../src/core/workspace-manager";
import { createNshSession, type NshTerminalRenderState } from "../terminal/session";

/** 描画に要る分だけを抜き出したもの。出力のたびには変わらないので、これが変わったときだけ描き直す */
export interface LayoutView {
  layout: TileNode | null;
  focusedTileId: TileId | null;
  zoomedTileId: TileId | null;
  tabNames: Record<TabId, string>;
  /** 端末セッションの番号。PTYの起動を待っている（大きさがまだ分からない）タブはnull */
  sessionIds: Record<TabId, number | null>;
}

/** コアの`HostPlatform`はNodeの名前（nshの`process.platform`は"windows"・"macos"） */
export function hostPlatform(): HostPlatform {
  if (nshPlatform === "windows") return "win32";
  if (nshPlatform === "macos") return "darwin";
  return "linux";
}

function toView(state: AppRenderState): LayoutView {
  const board = state.workspace.board;
  const sessionIds: Record<TabId, number | null> = {};
  for (const [tabId, tab] of Object.entries(board?.tabs ?? {})) {
    const id = (tab as Partial<NshTerminalRenderState>).sessionId;
    sessionIds[tabId] = typeof id === "number" ? id : null;
  }
  return {
    layout: board?.layout ?? null,
    focusedTileId: board?.focusedTileId ?? null,
    zoomedTileId: board?.zoomedTileId ?? null,
    tabNames: board?.tabNames ?? {},
    sessionIds,
  };
}

export interface AppState {
  manager: WorkspaceManager;
  view: () => LayoutView;
  dispose(): void;
}

export interface AppStateOptions {
  getDefaultShell?: () => string | undefined;
  /** 端末セッションの作り方。省略時はRust拡張のPTY（テストで差し替える） */
  createSession?: CreateTerminalSession;
  onAllWorkspacesClosed(): void;
}

export function createAppState(options: AppStateOptions): AppState {
  let scheduled = false;
  const view = signal<LayoutView>(
    { layout: null, focusedTileId: null, zoomedTileId: null, tabNames: {}, sessionIds: {} },
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );

  // 出力のたびに呼ばれるので、まとめて1回だけ組み立て直す
  function scheduleRefresh(): void {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      view.set(toView(manager.snapshot()));
    });
  }

  const manager = createWorkspaceManager({
    initialCols: 80,
    initialRows: 24,
    onDirty: scheduleRefresh,
    onAllWorkspacesClosed: options.onAllWorkspacesClosed,
    getDefaultShell: options.getDefaultShell,
    createSession: options.createSession ?? ((opts) => createNshSession(opts)),
    platform: hostPlatform(),
  });
  view.set(toView(manager.snapshot()));

  return {
    manager,
    view,
    dispose() {
      manager.dispose();
    },
  };
}
