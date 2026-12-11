// テスト対象のアプリとCLIの解決。テスト本体が実装（Electrobun版・nsh版）の違いを知らずに済むよう、
// 違いはこのファイルと環境変数（NIWA_E2E_LAUNCHER・NIWA_E2E_CLI）に閉じ込める。

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const REPO_ROOT = resolve(import.meta.dir, "..", "..");

/** launcherと同じビルドに入っている、メインプロセスのバンドル */
function mainBundlePath(launcher: string): string {
  return join(dirname(dirname(launcher)), "Resources", "app", "bun", "index.js");
}

/**
 * 起動する実行ファイル。NIWA_E2E_LAUNCHERがあればそれを使う（nsh版など別実装を流すときの口）。
 * 無ければElectrobun版のwipビルドのlauncherを探す。electrobun devを経由しないのは、Hutchの
 * グローバルなビルドロックで常用中のインスタンスの起動・ビルドとぶつかるため
 * （docs/known-issues/hutch-electrobun-release-lock-blocks-concurrent-dev.md）
 *
 * 出力先はビルド時にNIWATERM_APP_NAMEを渡したか（electrobun.config.tsのbuildFolder）で変わり、
 * 両方に成果物が残っていることがあるため、新しいほうを使う
 */
export function resolveLauncher(): string {
  // WSL上のCLIはNIWATERM_SOCKETを見ずにTCPブリッジで既定のインスタンス（daily）へ繋ぐため、
  // ここで走らせると常用中のインスタンスを操作してしまう。アプリと同じOS上で流す
  if (process.platform !== "win32" && process.platform !== "darwin") {
    throw new Error(
      "E2Eテストはアプリをローカルで起動できるWindows・macOSでのみ実行できます（WSLからは mise run e2e を使う）",
    );
  }
  const override = process.env["NIWA_E2E_LAUNCHER"];
  if (override) return resolve(override);
  const candidates =
    process.platform === "win32"
      ? [
          join(
            REPO_ROOT,
            "build",
            "niwaterm-wip",
            "dev-win-x64",
            "niwaterm-wip-dev",
            "bin",
            "launcher.exe",
          ),
          join(REPO_ROOT, "build", "dev-win-x64", "niwaterm-wip-dev", "bin", "launcher.exe"),
        ]
      : ["build/niwaterm-wip", "build"].flatMap((dir) =>
          ["arm64", "x64"].map((arch) =>
            join(
              REPO_ROOT,
              dir,
              `dev-macos-${arch}`,
              "niwaterm-wip-dev.app",
              "Contents",
              "MacOS",
              "launcher",
            ),
          ),
        );
  const found = candidates
    .filter((path) => existsSync(path) && existsSync(mainBundlePath(path)))
    .map((path) => ({ path, builtAt: statSync(mainBundlePath(path)).mtimeMs }))
    .sort((a, b) => b.builtAt - a.builtAt)[0]?.path;
  if (!found) {
    throw new Error(
      `wipビルドのlauncherが見つかりません。先にwipをビルドするか、NIWA_E2E_LAUNCHERで実行ファイルを指定してください。探した場所:\n${candidates.join("\n")}`,
    );
  }
  // 隔離用の環境変数を知らない古いビルドは、起動すると手元のwipの状態を読み書きしてしまう
  if (!readFileSync(mainBundlePath(found), "utf8").includes("NIWATERM_STATE_DIR")) {
    throw new Error(
      `wipビルドが古く、E2Eテスト用に隔離できません（NIWATERM_STATE_DIRに未対応）。ビルドし直してください（macOSは mise run start、Windowsは mise run win:build）: ${found}`,
    );
  }
  return found;
}

/** `niwa` CLIを起動するコマンド。NIWA_E2E_CLIがあれば空白区切りのコマンドとして使う */
export function resolveCli(): string[] {
  const override = process.env["NIWA_E2E_CLI"];
  if (override) return override.split(/\s+/).filter(Boolean);
  return [process.execPath, join(REPO_ROOT, "packages", "cli", "src", "index.ts")];
}

/**
 * テスト中のタブで起動するシェル。ユーザーのrcファイル（プロンプト・エイリアス・シェル統合）を
 * 読ませると出力が環境ごとに変わるため、rcを読まない素のシェルに固定する
 */
export function testShellCommand(): string {
  return process.platform === "win32"
    ? "powershell.exe -NoLogo -NoProfile"
    : "/bin/bash --noprofile --norc";
}
