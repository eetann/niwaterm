// サイドバーを出すか・どのビューを出すか・幅。キーバインド・CLI・サイドバー自身のタブから切り替える。
// 隠したか・幅・ワークスペースの折りたたみは次の起動へ持ち越す（ui-state.json）。

import { signal } from "nsh";
import type { AppConfig } from "../config/app-config";
import { clampSidebarWidth, DEFAULT_SIDEBAR_WIDTH, WORKSPACES_VIEW_ID } from "../layout/Sidebar";
import { loadUiState, saveUiState } from "./ui-state";

export interface SidebarState {
  visible: () => boolean;
  view: () => string;
  width: () => number;
  /** 幅を変えて残す。広すぎ・狭すぎは丸める */
  setWidth(width: number): void;
  toggle(): void;
  /** ビューを出す。サイドバーを隠していれば出す */
  show(viewId: string): void;
  /** ビューを並び順で`delta`だけ進める（端は巡回する） */
  cycle(delta: 1 | -1): void;
  /** 折りたたんだワークスペースのid */
  collapsedWorkspaces: () => ReadonlySet<string>;
  /** ワークスペースの折りたたみを切り替えて残す */
  toggleWorkspaceCollapsed(workspaceId: string): void;
}

export function createSidebarState(config: AppConfig): SidebarState {
  const saved = loadUiState();
  const visible = signal(saved.sidebarHidden !== true);
  const width = signal(clampSidebarWidth(saved.sidebarWidth ?? DEFAULT_SIDEBAR_WIDTH));
  const setVisible = (next: boolean) => {
    if (next === visible()) return;
    visible.set(next);
    saveUiState({ sidebarHidden: !next });
  };
  const collapsed = signal<ReadonlySet<string>>(new Set(saved.collapsedWorkspaces ?? []));
  const view = signal(WORKSPACES_VIEW_ID);
  const viewIds = () => [WORKSPACES_VIEW_ID, ...config.resolved().customViews.map((v) => v.id)];
  return {
    visible,
    // 設定を読み直してビューが無くなったら、ワークスペース一覧へ戻す
    view: () => (viewIds().includes(view()) ? view() : WORKSPACES_VIEW_ID),
    width,
    setWidth(next) {
      const w = clampSidebarWidth(next);
      width.set(w);
      saveUiState({ sidebarWidth: w });
    },
    toggle: () => setVisible(!visible()),
    show(viewId) {
      view.set(viewId);
      setVisible(true);
    },
    cycle(delta) {
      const ids = viewIds();
      const index = Math.max(0, ids.indexOf(view()));
      view.set(ids[(index + delta + ids.length) % ids.length] ?? WORKSPACES_VIEW_ID);
      setVisible(true);
    },
    collapsedWorkspaces: collapsed,
    toggleWorkspaceCollapsed(workspaceId) {
      const next = new Set(collapsed());
      if (next.has(workspaceId)) next.delete(workspaceId);
      else next.add(workspaceId);
      collapsed.set(next);
      saveUiState({ collapsedWorkspaces: [...next] });
    },
  };
}
