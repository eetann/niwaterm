// プロジェクトローカル設定（<projectRoot>/.niwaterm/config.ts）の解決。探し方はElectrobun版の
// src/bun/project-config.tsと同じで、Board内のタブのcwdからは推測しない:
//
//   1. CLIから（layout apply等）… 実行したディレクトリから上向きに.niwaterm/を探し、無ければ
//      gitのメインワークツリー側も見る
//   2. 起動時（restoreMode: "layout"）… 紐づけを作った時点のprojectRootをそのまま読む

import type { LayoutsConfig } from "@niwaterm/config";
import { AppInfo } from "niwaterm-native";
import { normalizeLayouts } from "../../../src/core/config-resolve";
import type { LayoutSource } from "../../../src/core/layout-presets";
import { hostPlatform } from "../host-platform";
import { runShellCommand } from "../terminal/shell-run";
import { createConfigVm } from "./config-vm";

const PROJECT_CONFIG_DIR_NAME = ".niwaterm";
const PROJECT_CONFIG_ENTRY_NAME = "config.ts";

const isWindows = () => hostPlatform() === "win32";

function joinPath(dir: string, name: string): string {
  const sep = isWindows() ? "\\" : "/";
  return dir.endsWith("/") || dir.endsWith("\\") ? `${dir}${name}` : `${dir}${sep}${name}`;
}

/** 1つ上のディレクトリ。ルート（`/`・`C:\`）ならnull */
function parentDir(path: string): string | null {
  const trimmed = path.replace(/[\\/]+$/u, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (index < 0) return null;
  const parent = trimmed.slice(0, index);
  if (parent === "") return trimmed === "" ? null : "/";
  // `C:`は`C:\`（ドライブのルート）として扱う
  if (/^[A-Za-z]:$/u.test(parent)) return `${parent}\\`;
  return parent;
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || path.startsWith("\\\\") || /^[A-Za-z]:[\\/]/u.test(path);
}

export function projectConfigFilePath(projectRoot: string): string {
  return joinPath(joinPath(projectRoot, PROJECT_CONFIG_DIR_NAME), PROJECT_CONFIG_ENTRY_NAME);
}

function hasConfigDir(dir: string): boolean {
  return AppInfo.dirExists(joinPath(dir, PROJECT_CONFIG_DIR_NAME));
}

/** `startDir`から上向きに.niwaterm/を探す。ルートまで遡って無ければnull */
function findUpwards(startDir: string): string | null {
  let dir: string | null = startDir;
  while (dir !== null) {
    if (hasConfigDir(dir)) return dir;
    dir = parentDir(dir);
  }
  return null;
}

/**
 * gitのメインワークツリーのルート。`git rev-parse --git-common-dir`はリンクされたワークツリーからでも
 * メインツリー側の.gitを指すので、その親がルートになる。gitが無い・リポジトリの外ならnull
 */
async function mainWorktreeRoot(cwd: string): Promise<string | null> {
  try {
    const result = await runShellCommand("git rev-parse --git-common-dir", { cwd });
    const out = result.stdout.trim();
    if (result.exitCode !== 0 || out === "") return null;
    // メインツリーの中では".git"のような相対パスが返る
    const gitCommonDir = isAbsolutePath(out) ? out : joinPath(cwd, out);
    return parentDir(gitCommonDir);
  } catch {
    return null;
  }
}

/** `cwd`に対応するプロジェクトルート（.niwaterm/を持つディレクトリ）。無ければnull */
export async function resolveProjectRoot(cwd: string | undefined): Promise<string | null> {
  if (!cwd) return null;
  const direct = findUpwards(cwd);
  if (direct) return direct;
  const mainRoot = await mainWorktreeRoot(cwd);
  return mainRoot !== null && hasConfigDir(mainRoot) ? mainRoot : null;
}

/** <projectRoot>/.niwaterm/config.tsのlayoutsを、グローバル設定と同じ検証を通して返す。読めなければ空 */
export function loadProjectLayouts(projectRoot: string): LayoutsConfig {
  const path = projectConfigFilePath(projectRoot);
  const packageEntry = AppInfo.configPackageEntry();
  if (!packageEntry || !AppInfo.fileExists(path)) return {};
  // プロジェクトの設定は`niwa`を使わないので、呼ばれたら失敗させる
  const vm = createConfigVm(path, packageEntry, {
    niwa: {},
    log: (level, message) => console.log(`[config] ${path} ${level}: ${message}`),
  });
  try {
    const result = vm.load((config) =>
      typeof config === "object" && config !== null
        ? null
        : `NiwatermProjectConfigの形のexportがありません: ${path}`,
    );
    if ("error" in result) {
      console.error(`[config] プロジェクトの設定を読めませんでした (${path}): ${result.error}`);
      return {};
    }
    const layouts = (result.config as { layouts?: unknown }).layouts;
    return normalizeLayouts(layouts, `${path} layouts`);
  } finally {
    vm.dispose();
  }
}

/** グローバル設定のlayoutsと、ディスク上のプロジェクトローカル設定を合わせたプリセットの読み出し元 */
export function createLayoutSource(global: LayoutsConfig): LayoutSource {
  return {
    global,
    resolveProjectRoot,
    loadProjectLayouts: async (projectRoot) => loadProjectLayouts(projectRoot),
  };
}
