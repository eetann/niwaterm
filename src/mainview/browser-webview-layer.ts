import type { TabId } from "../bun/tile-layout";
import type { WorkspaceListEntry } from "../bun/workspace-manager";

/** 全ワークスペース・全Boardに存在するブラウザタブのtabIdを集める */
export function collectBrowserTabIds(
  workspaces: readonly Pick<WorkspaceListEntry, "boards">[],
): Set<TabId> {
  const tabIds = new Set<TabId>();
  for (const workspace of workspaces) {
    for (const board of workspace.boards) {
      for (const [tabId, entry] of Object.entries(board.tabKinds)) {
        if (entry.kind === "browser") tabIds.add(tabId);
      }
    }
  }
  return tabIds;
}

export interface LayerRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * slotの矩形をwebviewへ写す値を返す。写す必要が無ければnull。
 * 大きさ0（slotが非表示）のときは直前の矩形のまま据え置く。Electrobunは大きさ0の矩形を
 * ネイティブへ送らないうえ、一度も有効な大きさで同期されないまま生成されたwebviewは不正な
 * 大きさで固まるため、0を写して得るものが無い
 */
export function nextLayerRect(
  slot: { x: number; y: number; width: number; height: number },
  current: LayerRect | null,
): LayerRect | null {
  if (slot.width === 0 && slot.height === 0) return null;
  const next = { left: slot.x, top: slot.y, width: slot.width, height: slot.height };
  if (
    current &&
    current.left === next.left &&
    current.top === next.top &&
    current.width === next.width &&
    current.height === next.height
  ) {
    return null;
  }
  return next;
}
