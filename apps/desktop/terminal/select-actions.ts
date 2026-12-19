// マウスで選択を終えたときの設定の動作（`mouse.copyOnSelect`・`mouse.copyModeOnSelect`）。

import type { ResolvedMouseConfig } from "@niwaterm/config";
import type { TabId } from "../../../packages/core/tile-layout";
import type { WorkspaceManager } from "../../../packages/core/workspace-manager";
import { selectedTextOf, selectionRangeOf } from "./session";

export interface SelectionEndHost {
  writeClipboard(text: string): void;
  enterCopyMode: WorkspaceManager["enterCopyMode"];
}

/**
 * 端末`sessionId`（タブ`tabId`）でマウスの選択を終えた。両方有効なら、コピーしてからコピーモードへ入る
 * （入ると選択を外すため、逆の順では写す選択が無くなる）
 */
export function handleSelectionEnd(
  mouse: Pick<ResolvedMouseConfig, "copyOnSelect" | "copyModeOnSelect">,
  host: SelectionEndHost,
  tabId: TabId,
  sessionId: number,
): void {
  if (mouse.copyOnSelect) {
    const text = selectedTextOf(sessionId);
    if (text) host.writeClipboard(text);
  }
  if (mouse.copyModeOnSelect) {
    // 矩形選択はコピーモードへ引き継げないので、範囲がnullになって入らない
    const range = selectionRangeOf(sessionId);
    if (range) host.enterCopyMode(tabId, { anchor: range.start, cursor: range.end });
  }
}
