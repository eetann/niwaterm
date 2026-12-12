// コマンドパレットに並べる項目を組み立てる。並び・文言はElectrobun版の
// src/mainview/react/command-palette.tsxと揃える（アクションの定義は共有のsrc/core/command-palette-actions.ts）。

import type {
  KeybindAction,
  ResolvedBoardPhase,
  ResolvedCommandTemplateConfig,
  ShellProfile,
} from "@niwaterm/config";
import {
  boardPhaseActionDefs,
  COMMAND_PALETTE_ACTIONS,
  type CommandPaletteActionDef,
  sidebarViewActionDefs,
} from "../../../src/core/command-palette-actions";
import type { SidebarWorkspaceItem } from "../../../src/core/sidebar-props";

/** 選んだときに行うこと */
export type PaletteRun =
  | { kind: "action"; action: Exclude<KeybindAction, "command-palette"> }
  | { kind: "template"; templateId: string }
  | { kind: "shellProfile"; shellProfileId: string }
  | { kind: "board"; workspaceId: string; boardId: string }
  | { kind: "workspace"; workspaceId: string };

export interface PaletteItem {
  /** nshのCommandへ渡すid。一意 */
  id: string;
  /** 検索と1行目に使う英語の名前 */
  label: string;
  /** 2行目に小さく出す説明 */
  description: string;
  /** labelのほかに検索で当てる語 */
  keywords: string[];
  group: string;
  /** lucideのアイコン名 */
  icon: string;
  /** 取り返しのつかない操作。アイコンを警告色にする */
  danger: boolean;
  /** 割り当てたキー。無ければundefined */
  shortcut?: string;
  run: PaletteRun;
}

export interface PaletteSources {
  shellProfiles: readonly ShellProfile[];
  /** サイドバーに出せるビュー。customViewが無ければ切り替え先が無いので空 */
  sidebarViews: readonly { id: string; name: string }[];
  boardPhases: readonly ResolvedBoardPhase[];
  workspaces: readonly SidebarWorkspaceItem[];
  commandTemplates: readonly ResolvedCommandTemplateConfig[];
  shortcutLabelFor: (action: KeybindAction) => string | undefined;
}

const TEMPLATE_GROUP = "テンプレート";

function actionItem(def: CommandPaletteActionDef, sources: PaletteSources): PaletteItem {
  return {
    id: `action:${def.action}`,
    label: def.labelEn,
    description: def.label,
    keywords: [def.label, ...(def.keywords ?? [])],
    group: def.category,
    icon: def.icon,
    danger: def.danger === true,
    shortcut: sources.shortcutLabelFor(def.action),
    run: { kind: "action", action: def.action },
  };
}

/**
 * 並べる項目。利用者のテンプレートを先頭に置き、残りはアクションのカテゴリ順。
 * シェルプロファイル・Board・ワークスペースの切り替え先は、それぞれのカテゴリの末尾へ足す。
 * アクティブなBoard・ワークスペースは選んでも何も起きないので除く。
 * 所属ワークスペース名はBoardの検索語に入れない。入れると「new workspace」等の検索が、
 * 先に並ぶBoardカテゴリの項目へ吸われる（docs/known-issues/cmdk-earlier-group-wins-over-better-match.md）
 */
export function buildPaletteItems(sources: PaletteSources): PaletteItem[] {
  const byGroup = new Map<string, PaletteItem[]>();
  const push = (item: PaletteItem) => {
    const list = byGroup.get(item.group) ?? [];
    list.push(item);
    byGroup.set(item.group, list);
  };
  for (const def of [
    ...COMMAND_PALETTE_ACTIONS,
    ...boardPhaseActionDefs(sources.boardPhases),
    ...sidebarViewActionDefs(sources.sidebarViews),
  ]) {
    push(actionItem(def, sources));
  }
  for (const profile of sources.shellProfiles) {
    push({
      id: `shell:${profile.id}`,
      label: `New Tab: ${profile.name}`,
      description: `${profile.name}で新しいタブを開く`,
      keywords: [`${profile.name}で新しいタブを開く`, profile.id, profile.command],
      group: "タブ",
      icon: "terminal",
      danger: false,
      run: { kind: "shellProfile", shellProfileId: profile.id },
    });
  }
  for (const workspace of sources.workspaces) {
    for (const board of workspace.boards) {
      if (board.active && workspace.active) continue;
      push({
        id: `board:${board.boardId}`,
        label: `Switch to Board: ${board.label}`,
        description: `${workspace.label}のBoard「${board.label}」へ切り替え`,
        keywords: [`Board「${board.label}」へ切り替え`],
        group: "Board",
        icon: "layout-dashboard",
        danger: false,
        run: { kind: "board", workspaceId: workspace.workspaceId, boardId: board.boardId },
      });
    }
  }
  for (const workspace of sources.workspaces) {
    if (workspace.active) continue;
    push({
      id: `workspace:${workspace.workspaceId}`,
      label: `Switch to Workspace: ${workspace.label}`,
      description: `ワークスペース「${workspace.label}」へ切り替え（Board ${workspace.boards.length}個）`,
      keywords: [`ワークスペース「${workspace.label}」へ切り替え`],
      group: "ワークスペース",
      icon: "folder-open",
      danger: false,
      run: { kind: "workspace", workspaceId: workspace.workspaceId },
    });
  }
  const templates: PaletteItem[] = sources.commandTemplates.map((template) => ({
    id: `template:${template.id}`,
    label: `Template: ${template.name}`,
    description: template.command,
    keywords: [template.command, template.description],
    group: TEMPLATE_GROUP,
    icon: "square-terminal",
    danger: false,
    run: { kind: "template", templateId: template.id },
  }));
  return [...templates, ...[...byGroup.values()].flat()];
}
