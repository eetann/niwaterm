import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * 利用者の設定ディレクトリ。アプリ側のapps/desktop/ext/niwaterm-native/src/paths.rsと同じ規則で、
 * NIWATERM_CONFIG_DIRがあればそちらを使う（このパッケージはアプリのコードをimportしないため重複させている。
 * nsh版のapps/desktop/ext/niwaterm-native/src/paths.rsも同じ規則）
 */
export function configDirPath(): string {
  const override = process.env["NIWATERM_CONFIG_DIR"];
  if (override) return resolve(override);
  return join(homedir(), ".config", "niwaterm");
}
