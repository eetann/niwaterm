// コマンドパレットの項目定義（src/core/command-palette-actions.ts）に、描くためのlucideの
// アイコン部品を付ける。定義はnsh版と共有するため、アイコンは名前で持っている。
import { CircleQuestionMark, icons, type LucideIcon } from "lucide-react";
import type { ResolvedBoardPhase } from "@niwaterm/config";
import {
  boardPhaseActionDefs as coreBoardPhaseActionDefs,
  COMMAND_PALETTE_ACTIONS as CORE_ACTIONS,
  type CommandPaletteActionDef as CoreActionDef,
  sidebarViewActionDefs as coreSidebarViewActionDefs,
} from "../core/command-palette-actions";
import { lucideIconKey } from "../core/lucide-icon-name";

export type { CommandPaletteCategory } from "../core/command-palette-actions";

export interface CommandPaletteActionDef extends Omit<CoreActionDef, "icon"> {
  icon: LucideIcon;
}

function withIcon(def: CoreActionDef): CommandPaletteActionDef {
  const icon = icons[lucideIconKey(def.icon) as keyof typeof icons] ?? CircleQuestionMark;
  return { ...def, icon };
}

export const COMMAND_PALETTE_ACTIONS: readonly CommandPaletteActionDef[] =
  CORE_ACTIONS.map(withIcon);

export function boardPhaseActionDefs(
  phases: readonly ResolvedBoardPhase[],
): CommandPaletteActionDef[] {
  return coreBoardPhaseActionDefs(phases).map(withIcon);
}

export function sidebarViewActionDefs(
  views: readonly { id: string; name: string }[],
): CommandPaletteActionDef[] {
  return coreSidebarViewActionDefs(views).map(withIcon);
}
