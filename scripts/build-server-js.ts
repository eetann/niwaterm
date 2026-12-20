// サーバーのJS（apps/server/js/main.ts）を、内蔵QuickJSでスクリプトとして評価できる1ファイルにまとめる（apps/server/build.rsが呼ぶ）。
// `path`はbunのブラウザ向けの代わり（POSIXだけ）ではなく、Windowsのパスも扱うapps/server/js/path.tsへ差し替える

import { join } from "node:path";

const [outfile] = Bun.argv.slice(2);
if (!outfile) throw new Error("usage: bun build.ts <outfile>");

const serverDir = join(import.meta.dir, "../apps/server");

const result = await Bun.build({
  entrypoints: [join(serverDir, "js/main.ts")],
  format: "iife",
  target: "browser",
  plugins: [
    {
      name: "server-path",
      setup(build) {
        build.onResolve({ filter: /^(node:)?path$/ }, () => ({
          path: join(serverDir, "js/path.ts"),
        }));
      },
    },
  ],
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
await Bun.write(outfile, result.outputs[0]!);
