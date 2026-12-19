// プロジェクトローカル設定（<projectRoot>/.niwaterm/config.ts）の解決。Board内のタブの
// cwdからは推測しない:
//
//   1. CLIから（layout apply等）… 実行したディレクトリから上向きに.niwaterm/を探し、無ければ
//      gitのメインワークツリー側も見る
//   2. 起動時（restoreMode: "layout"）… 紐づけを作った時点のprojectRootをそのまま読む
//
// ファイルの有無・gitの実行・設定VMは呼び出し側（GUIのRust拡張・サーバー）が渡す。

import type { LayoutsConfig } from "@niwaterm/config";
import { normalizeLayouts } from "./config-resolve";
import { createConfigVm, type OpenConfigVm } from "./config-vm";
import type { HostPlatform } from "./host-platform";
import type { LayoutSource } from "./layout-presets";
import type { ShellRunOptions, ShellRunResult } from "./niwa-api";

const PROJECT_CONFIG_DIR_NAME = ".niwaterm";
const PROJECT_CONFIG_ENTRY_NAME = "config.ts";

export interface ProjectConfigHost {
  platform: HostPlatform;
  dirExists(path: string): boolean;
  fileExists(path: string): boolean;
  /** `@niwaterm/config`として読ませるファイル。見つからなければnull（プロジェクトの設定を読まない） */
  packageEntry: string | null;
  /** `entry`を読む設定VM */
  openConfigVm(entry: string, packageEntry: string): OpenConfigVm;
  /** シェルのコマンドを1回動かす（gitのメインワークツリーを調べる） */
  runShell(command: string, opts: ShellRunOptions): Promise<ShellRunResult>;
  log(level: "log" | "error", message: string): void;
}

function joinPath(platform: HostPlatform, dir: string, name: string): string {
  const sep = platform === "win32" ? "\\" : "/";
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

export function projectConfigFilePath(platform: HostPlatform, projectRoot: string): string {
  return joinPath(
    platform,
    joinPath(platform, projectRoot, PROJECT_CONFIG_DIR_NAME),
    PROJECT_CONFIG_ENTRY_NAME,
  );
}

function hasConfigDir(host: ProjectConfigHost, dir: string): boolean {
  return host.dirExists(joinPath(host.platform, dir, PROJECT_CONFIG_DIR_NAME));
}

/** `startDir`から上向きに.niwaterm/を探す。ルートまで遡って無ければnull */
function findUpwards(host: ProjectConfigHost, startDir: string): string | null {
  let dir: string | null = startDir;
  while (dir !== null) {
    if (hasConfigDir(host, dir)) return dir;
    dir = parentDir(dir);
  }
  return null;
}

/**
 * gitのメインワークツリーのルート。`git rev-parse --git-common-dir`はリンクされたワークツリーからでも
 * メインツリー側の.gitを指すので、その親がルートになる。gitが無い・リポジトリの外ならnull
 */
async function mainWorktreeRoot(host: ProjectConfigHost, cwd: string): Promise<string | null> {
  try {
    const result = await host.runShell("git rev-parse --git-common-dir", { cwd });
    const out = result.stdout.trim();
    if (result.exitCode !== 0 || out === "") return null;
    // メインツリーの中では".git"のような相対パスが返る
    const gitCommonDir = isAbsolutePath(out) ? out : joinPath(host.platform, cwd, out);
    return parentDir(gitCommonDir);
  } catch {
    return null;
  }
}

/** `cwd`に対応するプロジェクトルート（.niwaterm/を持つディレクトリ）。無ければnull */
export async function resolveProjectRoot(
  host: ProjectConfigHost,
  cwd: string | undefined,
): Promise<string | null> {
  if (!cwd) return null;
  const direct = findUpwards(host, cwd);
  if (direct) return direct;
  const mainRoot = await mainWorktreeRoot(host, cwd);
  return mainRoot !== null && hasConfigDir(host, mainRoot) ? mainRoot : null;
}

/** <projectRoot>/.niwaterm/config.tsのlayoutsを、グローバル設定と同じ検証を通して返す。読めなければ空 */
export function loadProjectLayouts(host: ProjectConfigHost, projectRoot: string): LayoutsConfig {
  const path = projectConfigFilePath(host.platform, projectRoot);
  const { packageEntry } = host;
  if (!packageEntry || !host.fileExists(path)) return {};
  // プロジェクトの設定は`niwa`を使わないので、呼ばれたら失敗させる
  const vm = createConfigVm(host.openConfigVm(path, packageEntry), {
    niwa: {},
    log: (level, message) => host.log("log", `[config] ${path} ${level}: ${message}`),
  });
  try {
    const result = vm.load((config) =>
      typeof config === "object" && config !== null
        ? null
        : `NiwatermProjectConfigの形のexportがありません: ${path}`,
    );
    if ("error" in result) {
      host.log("error", `[config] プロジェクトの設定を読めませんでした (${path}): ${result.error}`);
      return {};
    }
    const layouts = (result.config as { layouts?: unknown }).layouts;
    return normalizeLayouts(layouts, `${path} layouts`);
  } finally {
    vm.dispose();
  }
}

/** グローバル設定のlayoutsと、ディスク上のプロジェクトローカル設定を合わせたプリセットの読み出し元 */
export function createLayoutSource(global: LayoutsConfig, host: ProjectConfigHost): LayoutSource {
  return {
    global,
    resolveProjectRoot: (cwd) => resolveProjectRoot(host, cwd),
    loadProjectLayouts: async (projectRoot) => loadProjectLayouts(host, projectRoot),
  };
}
