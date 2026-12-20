// テスト用のアプリの状態。サーバーの代わりに手元のWindowManagerを動かし、その状態から描画に要る形を作る。
// 端末セッションは描かない偽物（fake-session.ts）を渡す

import { signal, type Signal } from "nsh";
import type { CreateTerminalSession } from "../../../../packages/core/terminal-session";
import { createWindowManager, type WindowId } from "../../../../packages/core/window-manager";
import { hostPlatform } from "../../host-platform";
import {
  type AppState,
  type AppStates,
  EMPTY_VIEW,
  type LayoutView,
  sameJson,
  toView,
} from "../app-state";

export type LocalWindowManager = ReturnType<typeof createWindowManager>;

export interface LocalAppStates extends AppStates {
  /** 手元で動かしているモデル。テストがタブ変数・Boardの起動時レイアウトなどを直接書く */
  manager: LocalWindowManager;
}

export function createLocalAppState(options: {
  createSession: CreateTerminalSession;
}): LocalAppStates {
  const revision = signal(0);
  let disposed = false;
  const views = new Map<WindowId, Signal<LayoutView>>();
  const windows = signal<WindowId[]>([]);
  const focusedWindow = signal<WindowId>("");
  const forWindowCache = new Map<WindowId, AppState>();
  const dirty = new Set<WindowId>();
  let scheduled = false;

  function scheduleRefresh(windowId: WindowId): void {
    if (disposed) return;
    dirty.add(windowId);
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (disposed) return;
      for (const id of dirty) refreshNow(id);
      dirty.clear();
      revision.update((n) => n + 1);
    });
  }

  function refreshNow(windowId: WindowId): void {
    const view = views.get(windowId);
    if (!view || !manager.hasWindow(windowId)) return;
    const snap = manager.snapshotOf(windowId);
    if (snap) view.set(toView(snap, sessionIdOf));
  }

  function addWindow(windowId: WindowId): void {
    if (views.has(windowId)) return;
    views.set(windowId, signal<LayoutView>(EMPTY_VIEW, { equals: sameJson }));
    windows.set([...windows(), windowId]);
  }

  const manager = createWindowManager({
    initialCols: 80,
    initialRows: 24,
    onDirty: scheduleRefresh,
    onWindowOpened: (windowId) => {
      addWindow(windowId);
      focusedWindow.set(windowId);
    },
    onWindowClosed: (windowId) => {
      views.delete(windowId);
      forWindowCache.delete(windowId);
      windows.set(windows().filter((id) => id !== windowId));
      focusedWindow.set(manager.getFocusedWindowId());
    },
    onAllWindowsClosed: () => {},
    createSession: options.createSession,
    platform: hostPlatform(),
  });
  addWindow(manager.mainWindowId);
  focusedWindow.set(manager.mainWindowId);
  refreshNow(manager.mainWindowId);

  function forWindow(windowId: WindowId): AppState {
    const cached = forWindowCache.get(windowId);
    if (cached) return cached;
    const state: AppState = {
      manager: manager.managerOf(windowId),
      view: () => views.get(windowId)?.() ?? EMPTY_VIEW,
      refresh: () => scheduleRefresh(windowId),
      revision,
      dispose: () => {},
    };
    forWindowCache.set(windowId, state);
    return state;
  }

  return {
    manager,
    view: () => views.get(focusedWindow())?.() ?? EMPTY_VIEW,
    windows,
    forWindow,
    focusWindow(windowId) {
      manager.setFocusedWindow(windowId);
      focusedWindow.set(manager.getFocusedWindowId());
      scheduleRefresh(windowId);
    },
    refresh: () => {
      for (const id of views.keys()) scheduleRefresh(id);
    },
    revision,
    dispose() {
      if (disposed) return;
      disposed = true;
      manager.dispose();
    },
  };
}

/** 偽の端末セッションは描画部品へ渡す番号を持たない */
function sessionIdOf(): number | null {
  return null;
}
