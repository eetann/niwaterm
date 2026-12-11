// E2Eテストの実行口。テストファイルは`*.e2e.ts`と名付け、通常の`bun test`（単体テスト）には
// 拾わせない（GUIアプリを起動するため、アプリを動かせない環境やCIの単体テストで走ると困る）。
// bun testは規約外の名前のファイルも明示的なパスで渡せば実行するので、ここで列挙して渡す。
//
// 使い方: bun e2e/run.ts [ファイル名の一部...] [-- bun testへ渡す引数]

import { Glob } from "bun";
import { REPO_ROOT } from "./harness/target";

const separator = process.argv.indexOf("--");
const filters = process.argv.slice(2, separator === -1 ? undefined : separator);
const passthrough = separator === -1 ? [] : process.argv.slice(separator + 1);

const files = [...new Glob("e2e/**/*.e2e.ts").scanSync({ cwd: REPO_ROOT })]
  .map((file) => file.replaceAll("\\", "/"))
  .filter((file) => filters.length === 0 || filters.some((filter) => file.includes(filter)))
  .sort();

if (files.length === 0) {
  console.error(`該当するE2Eテストがありません: ${filters.join(" ")}`);
  process.exit(1);
}

const proc = Bun.spawn(
  [
    process.execPath,
    "test",
    "--timeout",
    "120000",
    ...passthrough,
    ...files.map((file) => `./${file}`),
  ],
  { cwd: REPO_ROOT, stdio: ["inherit", "inherit", "inherit"] },
);

process.exit(await proc.exited);
