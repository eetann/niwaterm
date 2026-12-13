// コマンドテンプレートの欄に前回入れた値（rememberLastValues）の保存。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  createTextRememberedValuesStore,
  type RememberedValuesStore,
} from "../core/command-templates";
import { appSupportDir } from "./app-paths";

export function rememberedValuesFilePath(): string {
  return join(appSupportDir(), "command-template-values.json");
}

/** ファイル`path`へ保存するRememberedValuesStore（形式はcreateTextRememberedValuesStore） */
export function createFileRememberedValuesStore(path: string): RememberedValuesStore {
  return createTextRememberedValuesStore({
    read: () => readFileSync(path, "utf8"),
    write: (text) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    },
    log: (message) => console.log(`[bun] ${message}`),
  });
}
