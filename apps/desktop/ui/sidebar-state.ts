// サイドバーを出すか・どのビューを出すか。キーバインド・CLI・サイドバー自身のタブから切り替える。

import { signal } from "nsh";
import type { AppConfig } from "../config/app-config";
import { WORKSPACES_VIEW_ID } from "../layout/Sidebar";

export interface SidebarState {
  visible: () => boolean;
  view: () => string;
  toggle(): void;
  /** ビューを出す。サイドバーを隠していれば出す */
  show(viewId: string): void;
  /** ビューを並び順で`delta`だけ進める（端は巡回する） */
  cycle(delta: 1 | -1): void;
}

export function createSidebarState(config: AppConfig): SidebarState {
  const visible = signal(true);
  const view = signal(WORKSPACES_VIEW_ID);
  const viewIds = () => [WORKSPACES_VIEW_ID, ...config.resolved().customViews.map((v) => v.id)];
  return {
    visible,
    // 設定を読み直してビューが無くなったら、ワークスペース一覧へ戻す
    view: () => (viewIds().includes(view()) ? view() : WORKSPACES_VIEW_ID),
    toggle: () => visible.set(!visible()),
    show(viewId) {
      view.set(viewId);
      visible.set(true);
    },
    cycle(delta) {
      const ids = viewIds();
      const index = Math.max(0, ids.indexOf(view()));
      view.set(ids[(index + delta + ids.length) % ids.length] ?? WORKSPACES_VIEW_ID);
      visible.set(true);
    },
  };
}
