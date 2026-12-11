// contrib/shell-integration/のスクリプトを読ませたシェルで使える機能。
// ブランチ名のタブ変数、終了時に動いていたコマンドの再実行（resume）、カレントディレクトリの引き継ぎ。
//
// macOSのbash（3.2）にはコマンドの実行開始を知らせるPS0が無く再実行を確かめられないため、
// macOSはzsh、Windowsはpowershell.exeに読ませる。どちらもrcを読まない状態から統合だけを読む

import { afterAll, beforeAll, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchApp, type TestApp, waitForPersisted } from "../harness/app";
import { hasGit, initRepo } from "../harness/git";
import { pickId } from "../harness/niwa";
import { cwdCommand, pickBracketed } from "../harness/shell";
import { REPO_ROOT } from "../harness/target";
import { waitFor } from "../harness/wait";

const isWindows = process.platform === "win32";
const INTEGRATION_DIR = join(REPO_ROOT, "contrib", "shell-integration");
/** 再実行を許すコマンドと、再実行されるはずの具体的なコマンド行 */
const SLEEP = isWindows ? "Start-Sleep" : "sleep";
const RESUMED = `${SLEEP} 301`;
/** 先頭に空白を付けたコマンドは記録されない */
const UNRECORDED = ` ${SLEEP} 302`;

let app: TestApp;
let repoDir: string;

/** タブで起動するシェル。統合スクリプトだけを読ませる */
function integratedShell(root: string): string {
  if (isWindows) {
    // パスに空白や記号を含まない使い捨てディレクトリへ写してから読む（BOM付きのまま写す）。
    // 実行ポリシーが既定（Restricted）の環境でも読めるよう、このプロセスに限って外す
    const script = join(root, "niwaterm.ps1");
    copyFileSync(join(INTEGRATION_DIR, "niwaterm.ps1"), script);
    return `powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -NoExit -Command . ${script}`;
  }
  const zdotdir = join(root, "zdotdir");
  mkdirSync(zdotdir);
  writeFileSync(join(zdotdir, ".zshrc"), `source '${join(INTEGRATION_DIR, "niwaterm.zsh")}'\n`);
  return `/usr/bin/env ZDOTDIR=${zdotdir} /bin/zsh -d`;
}

beforeAll(async () => {
  app = await launchApp({
    cliOnPath: true,
    config: (root) => {
      repoDir = join(root, "repo");
      mkdirSync(repoDir);
      return { shell: { default: integratedShell(root) }, resume: { allow: [SLEEP] } };
    },
  });
  if (hasGit) await initRepo(repoDir, "e2e-branch");
});

afterAll(async () => {
  await app?.stop();
});

async function activeBoard() {
  const tree = await app.niwa.list();
  return tree.workspaces.find((w) => w.active)!.boards.find((b) => b.active)!;
}

function samePath(actual: string, expected: string): boolean {
  const normalize = (path: string) => {
    const real = realpathSync.native(path);
    return isWindows ? real.toLowerCase() : real;
  };
  return normalize(actual) === normalize(expected);
}

test.skipIf(!hasGit)(
  "gitリポジトリへ入ると、プロンプトのたびにブランチ名がタブ変数branchに入る",
  async () => {
    const tabId = (await activeBoard()).tabs[0]!.id;
    await app.niwa.sendLine(tabId, `cd ${repoDir}`);
    await waitFor(async () => (await app.niwa.findTab(tabId))?.vars["branch"] === "e2e-branch", {
      message: "タブ変数branchにブランチ名が入りませんでした",
    });
  },
);

test.skipIf(isWindows)(
  "新しいタブは、元のタブがいたディレクトリで開く（PowerShellは知らせないので対象外）",
  async () => {
    const board = await activeBoard();
    const tabId = pickId(await app.niwa.ok(["tab", "new", "--tile", board.tiles[0]!.id]), "tab");
    await app.niwa.sendLine(tabId, cwdCommand("CWD"));
    const text = await app.niwa.waitForCapture(tabId, (t) => Boolean(pickBracketed(t, "CWD")));
    expect(samePath(pickBracketed(text, "CWD")!, repoDir)).toBe(true);
  },
);

test("resume.allowのコマンドは、終了時に動いていれば次の起動で打ち直される", async () => {
  const board = await activeBoard();
  const resumed = board.tabs[0]!.id;
  await app.niwa.ok(["tab", "var", "set", "--tab", resumed, "e2e", "resumed"]);
  const unrecorded = pickId(await app.niwa.ok(["tab", "new", "--tile", board.tiles[0]!.id]), "tab");
  await app.niwa.ok(["tab", "var", "set", "--tab", unrecorded, "e2e", "unrecorded"]);

  await app.niwa.sendLine(resumed, RESUMED);
  await app.niwa.sendLine(unrecorded, UNRECORDED);
  await waitForPersisted(app, (text) => text.includes(RESUMED));
  // 先頭に空白を付けたコマンドは記録されない
  expect(await Bun.file(join(app.stateDir, "workspaces.json")).text()).not.toContain(
    `${SLEEP} 302`,
  );

  await app.restart();
  const tabs = (await activeBoard()).tabs;
  const byRole = (role: string) => tabs.find((t) => t.vars["e2e"] === role)!.id;
  await app.niwa.waitForCapture(byRole("resumed"), RESUMED);
  // 打ち直されたコマンドがまた記録されるまで待つと、記録されなかった側との差がはっきりする
  await waitForPersisted(app, (text) => text.includes(RESUMED));
  expect(await app.niwa.capture(byRole("unrecorded"))).not.toContain(`${SLEEP} 302`);
});

test("board resume set offにしたBoardでは打ち直さない", async () => {
  const board = await activeBoard();
  await app.niwa.ok(["board", "resume", "set", "--board", board.id, "off"]);
  await waitForPersisted(app, (text) => text.includes('"resume": false'));
  await app.restart();
  const tabId = (await activeBoard()).tabs.find((t) => t.vars["e2e"] === "resumed")!.id;
  // 打ち直されないことは、別の目印が先に出るのを見て確かめる
  await app.niwa.echoAndWait(tabId, "resume-off-marker");
  expect(await app.niwa.capture(tabId)).not.toContain(RESUMED);
});
