// ユーザー設定ファイル（~/.config/niwaterm/niwaterm.config.ts）の読み込み。値の解決はcore/config-resolve.tsが持つ。
// ファイル不在・importエラー・スキーマ不一致いずれでも例外を投げない（persistence.tsのloadPersistedStateと同じ設計）。

import { existsSync, rmSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, rm, stat, symlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { NiwaNotifyOptions, NiwatermConfig, ShellProfile } from "@niwaterm/config";
import {
  createMemoryRememberedValuesStore,
  type RememberedValuesStore,
} from "../core/command-templates";
import {
  type ConfigHost,
  isNiwatermConfig,
  resolveConfig,
  type ResolvedConfig,
} from "../core/config-resolve";
import type { WorkspaceManager } from "../core/workspace-manager";
import { resolveBackgroundImage } from "./background-image";
import { cliConnectionEnv } from "./cli-connection-env";
import { readClipboardText, writeClipboardText } from "./clipboard";
import { CONFIG_TYPES_DIR_NAME, registerConfigModule } from "./config-module";
import { HOST_PLATFORM } from "./host-platform";
import { runShellCommand } from "./shell-run";

/**
 * 設定ディレクトリ。NIWATERM_CONFIG_DIRが設定されていればそちらを使う（開発中ビルドへ普段遣いとは
 * 別の設定を読ませるための口）。相対パスはアプリのcwd基準になり予測しづらいため絶対パスで渡す。
 */
export function configDirPath(): string {
  const override = process.env["NIWATERM_CONFIG_DIR"];
  if (override) return resolve(override);
  return join(homedir(), ".config", "niwaterm");
}

export function configFilePath(): string {
  return join(configDirPath(), "niwaterm.config.ts");
}

// 前回importFreshConfigで使った一時ディレクトリを、コピー元ディレクトリごとに1つ覚えておき、
// 次回そのディレクトリの読み込みへ成功したときに削除する
// （importが失敗する可能性があるファイルを即座には消さず、常に「最後にimportへ成功した」ものを1世代分だけ残す）。
// グローバル設定とプロジェクトローカル設定（複数リポジトリぶん）を並行して読むため、
// 単一スロットではなくコピー元パスをキーにしたMapで管理する（互いの世代を消し合わないようにする）
const previousImportDirs = new Map<string, string>();

/**
 * configDirPath()配下のソースファイル（.ts/.js等）を毎回新しい一時ディレクトリへ実体コピーしてから
 * importする。Bunのimport()はURL単位でキャッシュされるため、エントリファイルにクエリ文字列を
 * 付けるだけではエントリファイルは再読み込みされても、そのファイルが相対importする非エントリの
 * ファイル（クエリなしの同じURL）は古い内容のままキャッシュされ続けてしまう。ディレクトリごと
 * 差し替えることでimportツリー全体を新しいURLの下に置き、再読み込みさせる。
 * node_modulesは巨大になりうるためコピーせずシンボリックリンクで繋ぐ（@niwaterm/config等の
 * パッケージimportの解決に必要）。
 */
export async function importFreshConfig(path: string): Promise<unknown> {
  const dir = dirname(path);
  const entryName = basename(path);
  registerConfigModule();
  const importDir = await mkdtemp(join(tmpdir(), "niwaterm-config-"));
  try {
    await copyConfigSources(dir, importDir);
    const mod: unknown = await import(pathToFileURL(join(importDir, entryName)).href);
    const staleDir = previousImportDirs.get(dir);
    previousImportDirs.set(dir, importDir);
    if (staleDir) {
      await rm(staleDir, { recursive: true, force: true }).catch(() => {});
    }
    return mod;
  } catch (err) {
    await rm(importDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

/**
 * node_modulesはシンボリックリンク、それ以外のファイル・ディレクトリは再帰的に実体コピーする。
 * エントリ自体がシンボリックリンク（dotfiles管理等でniwaterm.config.ts等をリンクしている場合）だと
 * Dirent.isFile()/isDirectory()はリンク先をフォローせずどちらもfalseになるため、statでリンク先の
 * 種別を判定してからコピーする。
 */
async function copyConfigSources(srcDir: string, destDir: string): Promise<void> {
  const entries = await readdir(srcDir, { withFileTypes: true });
  await Promise.all(
    entries.map(async (entry) => {
      const srcPath = join(srcDir, entry.name);
      const destPath = join(destDir, entry.name);
      if (entry.name === CONFIG_TYPES_DIR_NAME) return;
      if (entry.name === "node_modules") {
        await symlink(srcPath, destPath, "dir");
        return;
      }
      // リンク切れ（設定と無関係なファイルのリンク先が消えた場合など）は読み飛ばす。
      // 1つでもstatで例外を投げると、設定全体が読めなくなるため
      const linkTarget = entry.isSymbolicLink() ? await stat(srcPath).catch(() => null) : null;
      if (entry.isSymbolicLink() && !linkTarget) return;
      const isDir = linkTarget ? linkTarget.isDirectory() : entry.isDirectory();
      if (isDir) {
        await mkdir(destPath, { recursive: true });
        await copyConfigSources(srcPath, destPath);
        return;
      }
      await copyFile(srcPath, destPath);
    }),
  );
}

/** アプリ終了時に一時importディレクトリを片付ける（index.tsのcleanup()から呼ぶ） */
export function cleanupConfigImportDir(): void {
  for (const dir of previousImportDirs.values()) {
    rmSync(dir, { recursive: true, force: true });
  }
  previousImportDirs.clear();
}

export interface LoadUserConfigResult {
  /** 読み込めた設定。ファイル不在・読み込み失敗はnull */
  config: NiwatermConfig | null;
  /**
   * 読み込めなかった理由。ファイル不在と成功時はnull。
   * 「設定ファイルはあるのに読めていない」をファイル不在と区別するために分けている
   * （呼び出し元は前者でだけ直前の設定を残す）
   */
  error: string | null;
}

/** importFreshConfigが作る一時ディレクトリのパス。mkdtempがプレフィックスへ6文字を足す */
const TEMP_IMPORT_DIR_PATTERN = /[^\s"']*niwaterm-config-[A-Za-z0-9]{6}/gu;

/**
 * エラーメッセージに出る一時importディレクトリのパスを、元の設定ディレクトリへ戻す。
 * importFreshConfigがソースをコピーしてから読むため、そのまま見せるとユーザーが見たことのない
 * パスが出て、どのファイルを直せばよいのか分からなくなる
 */
export function restoreConfigDirInMessage(message: string, configDir: string): string {
  return message.replaceAll(TEMP_IMPORT_DIR_PATTERN, configDir);
}

/**
 * ファイル不在・importエラー・exportがNiwatermConfigの形をしていない、いずれでも例外を投げない。
 * 一時ディレクトリへソースをコピーしてからimportし、毎回ファイルツリーの最新内容を読み込む（ホットリロード対応）。
 */
export async function loadUserConfig(path: string): Promise<LoadUserConfigResult> {
  try {
    if (!(await Bun.file(path).exists())) return { config: null, error: null };
    const mod = await importFreshConfig(path);
    const candidate = (mod as { default?: unknown }).default ?? mod;
    if (!isNiwatermConfig(candidate)) {
      return { config: null, error: `NiwatermConfigの形のexportがありません: ${path}` };
    }
    return { config: candidate, error: null };
  } catch (err) {
    return { config: null, error: restoreConfigDirInMessage(String(err), dirname(path)) };
  }
}

const configHost: ConfigHost = {
  platform: HOST_PLATFORM,
  resolveBackgroundImage,
  resolveConfigFile(path) {
    const filePath = resolve(configDirPath(), path);
    return { path: filePath, url: pathToFileURL(filePath).href, exists: existsSync(filePath) };
  },
};

/**
 * 設定ファイルを読み込んで解決する（起動時・ホットリロード時共通）。
 * detectedShellProfilesはOS依存の非同期処理（Windows起動時のwsl.exe呼び出し等）を伴うため、
 * このモジュールでは扱わず呼び出し元（index.ts）が事前に解決した結果を渡す
 */
export async function loadAndResolveConfig(
  path: string,
  workspaceManager: WorkspaceManager,
  detectedShellProfiles: ShellProfile[] = [],
  sendNotification: (opts: NiwaNotifyOptions) => void = () => {},
  reloadConfig: () => Promise<void> = async () => {},
  openLinkExternal: (url: string) => void = () => {},
  rememberedValues: RememberedValuesStore = createMemoryRememberedValuesStore(),
  openCommandTemplate: (id: string) => void = () => {},
): Promise<ResolvedConfig> {
  const { config, error } = await loadUserConfig(path);
  return resolveConfig(config, error, {
    host: configHost,
    detectedShellProfiles,
    niwaApi: {
      workspaceManager,
      clipboard: { read: readClipboardText, write: writeClipboardText },
      runShell: runShellCommand,
      now: () => Date.now(),
      getShellRunEnv: cliConnectionEnv,
      sendNotification,
      reloadConfig,
      openLinkExternal,
    },
    rememberedValues,
    openCommandTemplate,
  });
}
