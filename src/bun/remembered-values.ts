// コマンドテンプレートの欄に前回入れた値（rememberLastValues）の保存。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RememberedValuesStore } from "../core/command-templates";
import { appSupportDir } from "./app-paths";

export function rememberedValuesFilePath(): string {
  return join(appSupportDir(), "command-template-values.json");
}

/**
 * ファイルへ保存するRememberedValuesStore。アプリを再起動しても前回の値を初期値にできるよう、
 * 設定のホットリロードでは作り直さずアプリ起動中ずっと同じものを使う。
 * 読めない・壊れているファイルは空として扱い、例外を投げない
 */
export function createFileRememberedValuesStore(path: string): RememberedValuesStore {
  let cache: Record<string, Record<string, string>> | null = null;

  function load(): Record<string, Record<string, string>> {
    if (cache !== null) return cache;
    cache = {};
    try {
      const data: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (typeof data === "object" && data !== null) {
        for (const [id, values] of Object.entries(data)) {
          if (typeof values !== "object" || values === null) continue;
          cache[id] = Object.fromEntries(
            Object.entries(values).filter((entry): entry is [string, string] => {
              return typeof entry[1] === "string";
            }),
          );
        }
      }
    } catch {
      // 初回（ファイルが無い）・壊れたファイルは空から始める
    }
    return cache;
  }

  return {
    get(templateId) {
      return load()[templateId];
    },
    set(templateId, values) {
      const all = load();
      all[templateId] = values;
      try {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, `${JSON.stringify(all, null, 2)}\n`);
      } catch (err) {
        console.log(`[bun] failed to save command template values: ${String(err)}`);
      }
    },
  };
}
