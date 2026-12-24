// コマンドパレットに並べる項目を組み立てる（アクションの定義はpackages/core/command-palette-actions.ts）。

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
} from "../../../packages/core/command-palette-actions";
import type { SidebarWorkspaceItem } from "../../../packages/core/sidebar-props";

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

/**
 * nsh-baseのCommandが`query`で並べる項目のid（並び順）。Commandの絞り込みと同じく、
 * 前後の空白を除いて小文字にした語をラベルか検索語のどれかが含むものを、元の順のまま残す
 */
export function shownPaletteIds(items: readonly PaletteItem[], query: string): string[] {
  const folded = query.trim().toLowerCase();
  if (folded === "") return items.map((item) => item.id);
  return items
    .filter((item) =>
      [item.label, ...item.keywords].some((text) => text.toLowerCase().includes(folded)),
    )
    .map((item) => item.id);
}

/**
 * ハイライトを`by`の向きへ1つ動かした先。Commandの↑↓と同じく端では反対の端へ回り、
 * どれもハイライトしていなければ下へは先頭、上へは末尾から始める。並べる項目が無ければnull
 */
export function stepPaletteHighlight(
  shown: readonly string[],
  current: string | null,
  by: 1 | -1,
): string | null {
  if (shown.length === 0) return null;
  const at = current === null ? -1 : shown.indexOf(current);
  if (at === -1) return by === 1 ? shown[0]! : shown[shown.length - 1]!;
  return shown[(at + by + shown.length) % shown.length]!;
}
