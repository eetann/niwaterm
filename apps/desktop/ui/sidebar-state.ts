// サイドバーを出すか・どのビューを出すか・幅。キーバインド・CLI・サイドバー自身のタブから切り替える。
// 隠したかと幅は次の起動へ持ち越す（ui-state.json）。

import { signal } from "nsh";
import type { AppConfig } from "../config/app-config";
import { DEFAULT_SIDEBAR_WIDTH, WORKSPACES_VIEW_ID } from "../layout/Sidebar";
import { loadUiState, saveUiState } from "./ui-state";

export const MIN_SIDEBAR_WIDTH = 150;
export const MAX_SIDEBAR_WIDTH = 600;

function clampWidth(width: number): number {
  return Math.round(Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width)));
}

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
}

export function createSidebarState(config: AppConfig): SidebarState {
  const saved = loadUiState();
  const visible = signal(saved.sidebarHidden !== true);
  const width = signal(clampWidth(saved.sidebarWidth ?? DEFAULT_SIDEBAR_WIDTH));
  const setVisible = (next: boolean) => {
    if (next === visible()) return;
    visible.set(next);
    saveUiState({ sidebarHidden: !next });
  };
  const view = signal(WORKSPACES_VIEW_ID);
  const viewIds = () => [WORKSPACES_VIEW_ID, ...config.resolved().customViews.map((v) => v.id)];
  return {
    visible,
    // 設定を読み直してビューが無くなったら、ワークスペース一覧へ戻す
    view: () => (viewIds().includes(view()) ? view() : WORKSPACES_VIEW_ID),
    width,
    setWidth(next) {
      const w = clampWidth(next);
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
  };
}
