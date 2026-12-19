// ドキュメントサイトのスクリーンショットを撮り直す。E2Eと同じハーネスで隔離したniwatermを起動し、
// 画面の組み立てはniwa CLI、CLIで届かない操作（ウィンドウの大きさ・アプリのキー割り当て・撮影）は
// window.ps1で行う。Windows専用（WSLからは mise run docs:screenshots を使う）。
//
// 使い方: bun scripts/screenshots/run.ts [シーン名...]
//
// 環境変数:
//   NIWA_SHOTS_WSL_DISTRO  タブで開くWSLのディストロ（既定: NixOS）
//   NIWA_SHOTS_WSL_CWD     WSL側のこのリポジトリのパス。タブの作業ディレクトリと、
//                          タブの中で読む素材（fixtures/）の置き場所に使う
//   NIWA_SHOTS_OUT_DIR     画像の書き出し先（既定: このリポジトリ）。apps/website/…以下の構成で書く

import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { launchApp } from "../../e2e/harness/app";
import { REPO_ROOT } from "../../e2e/harness/target";
import { createShot, type Scene } from "./shot";
import { scenes } from "./scenes/index";

if (process.platform !== "win32") {
  console.error("Windows上で実行してください（WSLからは mise run docs:screenshots）");
  process.exit(1);
}

const wslCwd = process.env["NIWA_SHOTS_WSL_CWD"];
if (!wslCwd) {
  console.error("NIWA_SHOTS_WSL_CWD（WSL側のこのリポジトリのパス）を指定してください");
  process.exit(1);
}
const distro = process.env["NIWA_SHOTS_WSL_DISTRO"] || "NixOS";
const outDir = process.env["NIWA_SHOTS_OUT_DIR"] || REPO_ROOT;

const filters = process.argv.slice(2);
const selected = scenes.filter(
  (scene) => filters.length === 0 || filters.some((filter) => scene.name.includes(filter)),
);
if (selected.length === 0) {
  console.error(`該当するシーンがありません: ${filters.join(" ")}`);
  console.error(`シーン: ${scenes.map((scene) => scene.name).join(", ")}`);
  process.exit(1);
}

let failed = false;
for (const scene of selected) {
  console.log(`== ${scene.name}`);
  try {
    await runScene(scene);
  } catch (err) {
    failed = true;
    console.error(`${scene.name}の撮影に失敗しました:`, err);
  }
}
process.exit(failed ? 1 : 0);

async function runScene(scene: Scene): Promise<void> {
  const wsl = { distro, cwd: wslCwd! };
  const app = await launchApp({
    config: scene.config({ wsl }),
    prelude: scene.prelude,
    // WSLのタブはシェルの起動に時間がかかる
    startTimeoutMs: 90_000,
  });
  try {
    const shot = createShot(app, wsl, scene);
    await shot.window.prepare(scene.width, scene.height);
    await scene.setup(shot);
    for (const output of scene.outputs) {
      const path = join(outDir, output.path);
      mkdirSync(dirname(path), { recursive: true });
      await output.before?.(shot);
      await shot.window.capture(path, output);
      console.log(`  -> ${output.path}`);
    }
  } finally {
    await app.stop();
  }
}
