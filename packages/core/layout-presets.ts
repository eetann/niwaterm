// レイアウトプリセットの一覧と名前解決。設定ファイルの読み込み自体は呼び出し側が持つ。
import { isAbsolute, resolve } from "path";
import type { LayoutPreset, LayoutsConfig } from "@niwaterm/config";
import {
  BUILTIN_LAYOUT_DESCRIPTIONS,
  BUILTIN_LAYOUT_NAMES,
  type BuiltinLayoutName,
  isBuiltinLayoutName,
} from "./builtin-layouts";

/** プリセットの読み出し元 */
export interface LayoutSource {
  /** グローバル設定のlayouts */
  global: LayoutsConfig;
  /** cwdに対応するプロジェクトルート（.niwaterm/を持つディレクトリ）。無ければnull */
  resolveProjectRoot(cwd: string | undefined): Promise<string | null>;
  /** プロジェクトローカル設定のlayouts */
  loadProjectLayouts(projectRoot: string): Promise<LayoutsConfig>;
}

/** プリセット1件と、それがどこから解決されたか */
export type ResolvedLayoutPreset =
  | {
      kind: "config";
      name: string;
      preset: LayoutPreset;
      /** プロジェクトローカル由来ならそのルート。グローバル設定由来ならnull */
      projectRoot: string | null;
    }
  | {
      kind: "builtin";
      name: BuiltinLayoutName;
      /** ビルトインは設定ファイル由来ではないため常にnull（trust判定の対象外） */
      projectRoot: null;
    };

/**
 * プリセット名を解決する。project → global → ビルトインの順で探し、同名はproject側が優先される
 * （どちらが効いたかはResolvedLayoutPreset.projectRootで判別でき、CLI側の表示・trust promptの
 * 要否判定に使う）。ビルトインを最後に見るのは、同名のユーザー定義プリセットを隠さないため。
 */
export async function resolveLayoutPresetByName(
  name: string,
  cwd: string | undefined,
  source: LayoutSource,
): Promise<ResolvedLayoutPreset | null> {
  const projectRoot = await source.resolveProjectRoot(cwd);
  if (projectRoot) {
    const preset = (await source.loadProjectLayouts(projectRoot))[name];
    if (preset) return { kind: "config", name, preset, projectRoot };
  }
  const global = source.global[name];
  if (global) return { kind: "config", name, preset: global, projectRoot: null };
  if (isBuiltinLayoutName(name)) return { kind: "builtin", name, projectRoot: null };
  return null;
}

export interface LayoutListEntry {
  name: string;
  description?: string;
  /** プロジェクトローカル由来ならそのルート。グローバル設定・ビルトイン由来ならnull */
  projectRoot: string | null;
  /** 設定ファイルではなくビルトイン（builtin-layouts.ts）由来 */
  builtin?: boolean;
  /** 開くと失敗する誤り。listResolvedLayoutsにvalidateを渡したときだけ調べる */
  error?: string;
}

/**
 * cwdから見えるプリセットを一覧する。同名は優先される側だけを返す（実際にapplyされる方に揃える）。
 * 並び順はproject → global → ビルトインで、その中は名前順
 */
export async function listResolvedLayouts(
  cwd: string | undefined,
  source: LayoutSource,
  /**
   * プリセットの誤りを調べる。layout-apply.tsのvalidateLayoutPresetを渡す。
   * layout-apply.tsがこのファイルへ依存しているので、こちらからはimportしない
   */
  validate?: (preset: LayoutPreset) => string | null,
): Promise<LayoutListEntry[]> {
  const projectRoot = await source.resolveProjectRoot(cwd);
  const projectLayouts = projectRoot ? await source.loadProjectLayouts(projectRoot) : {};
  const toEntry = (name: string, preset: LayoutPreset, root: string | null): LayoutListEntry => {
    const entry: LayoutListEntry = { name, projectRoot: root };
    if (preset.description !== undefined) entry.description = preset.description;
    const error = validate?.(preset);
    if (error) entry.error = error;
    return entry;
  };
  const projectEntries = Object.entries(projectLayouts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, preset]) => toEntry(name, preset, projectRoot));
  const globalEntries = Object.entries(source.global)
    .filter(([name]) => !(name in projectLayouts))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, preset]) => toEntry(name, preset, null));
  const builtinEntries = BUILTIN_LAYOUT_NAMES.filter(
    (name) => !(name in projectLayouts) && !(name in source.global),
  ).map((name) => ({
    name,
    description: BUILTIN_LAYOUT_DESCRIPTIONS[name],
    projectRoot: null,
    builtin: true,
  }));
  return [...projectEntries, ...globalEntries, ...builtinEntries];
}

/**
 * レイアウトプリセットのtabConfig.cwdを解決する。
 * 相対パスはbase（プロジェクトローカルならprojectRoot、そうでなければCLIのcwd）基準で解決し、
 * 未指定ならbaseそのものを使う（baseも無ければundefinedを返し、newTab側の既定＝ホームに委ねる）
 */
export function resolveTabCwd(
  tabCwd: string | undefined,
  base: string | undefined,
): string | undefined {
  if (tabCwd === undefined) return base;
  if (isAbsolute(tabCwd)) return tabCwd;
  return base ? resolve(base, tabCwd) : tabCwd;
}
