// テスト対象のアプリとCLIの解決。起動する実行ファイル・CLIの違いはこのファイルと
// 環境変数（NIWA_E2E_LAUNCHER・NIWA_E2E_CLI）に閉じ込める。

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const REPO_ROOT = resolve(import.meta.dir, "..", "..");

/** `mise run package`がwip向けに作るパッケージの出力先 */
const WIP_PACKAGE_DIR = join(REPO_ROOT, "apps", "desktop", ".nsh", "out");

/**
 * macOSの.appの実行ファイル。nshは実行ファイル名からアプリ名の記号を落とす
 * （niwaterm-wip → niwatermwip）ので、名前を決め打ちせずInfo.plistから引く
 */
function macAppExecutable(app: string): string | null {
  const plist = join(app, "Contents", "Info.plist");
  if (!existsSync(plist)) return null;
  const match = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(
    readFileSync(plist, "utf8"),
  );
  return match ? join(app, "Contents", "MacOS", match[1] ?? "") : null;
}

/**
 * 起動する実行ファイル。NIWA_E2E_LAUNCHERがあればそれを使い、無ければ`mise run package`で作った
 * wipのパッケージを使う。開発用ホスト（`nsh run`）を経由しないのは、テストごとに起動し直す
 * アプリを常用中の開発サーバーとぶつけないため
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
  const found =
    process.platform === "win32"
      ? join(WIP_PACKAGE_DIR, "niwaterm-wip", "niwaterm-wip.exe")
      : macAppExecutable(join(WIP_PACKAGE_DIR, "niwaterm-wip.app"));
  if (!found || !existsSync(found)) {
    throw new Error(
      `wipのパッケージが見つかりません。先に mise run package でwipのパッケージを作るか、NIWA_E2E_LAUNCHERで実行ファイルを指定してください。探した場所: ${WIP_PACKAGE_DIR}`,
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
