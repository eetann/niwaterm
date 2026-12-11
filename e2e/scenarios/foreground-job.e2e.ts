// zshの行エディタから開いたエディタが、リサイズで止まらないこと（macOS。Windowsはシグナルを使わないため対象外）
// docs/known-issues/pty-resize-sigwinch-to-shell-suspends-foreground-job.md

import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchApp, type TestApp } from "../harness/app";
import { waitFor } from "../harness/wait";

const isMac = process.platform === "darwin";

let app: TestApp;

beforeAll(async () => {
  if (!isMac) return;
  app = await launchApp({ config: { shell: { default: "/bin/zsh -f" } } });
});

afterAll(async () => {
  await app?.stop();
});

test.skipIf(!isMac)("edit-command-lineで開いたvimが、リサイズしても止まらない", async () => {
  const tab = (await app.niwa.list()).workspaces[0]!.boards[0]!.tabs[0]!;
  await app.niwa.sendLine(
    tab.id,
    "autoload -Uz edit-command-line; zle -N edit-command-line; bindkey '^O' edit-command-line; export VISUAL='vim -N -u NONE -i NONE'",
  );
  await app.niwa.echoAndWait(tab.id, "zsh-ready");
  await app.niwa.ok(["tab", "send-keys", "--tab", tab.id, "--", "C-o"]);
  await app.niwa.waitForCapture(tab.id, /^~\s*$/m);

  // vimが動いていれば答えが返る。止まっているとzshのプロンプトが受け取り、答えは出ない。
  // リサイズの再描画は表示済みの答えを消すため、待つのは短く切り上げて呼び出し側で聞き直す
  let sequence = 0;
  const vimColumns = async (): Promise<number> => {
    const label = `C${++sequence}`;
    await app.niwa.sendLine(tab.id, `:echo "${label}=" . &columns`);
    const pattern = new RegExp(`${label}=(\\d+)`);
    return Number(
      pattern.exec(await app.niwa.waitForCapture(tab.id, pattern, { timeoutMs: 2000 }))![1],
    );
  };
  const before = await waitFor(vimColumns);
  await app.niwa.ok(["tile", "split", "--tile", tab.tileId, "--orientation", "vertical"]);
  await waitFor(async () => (await vimColumns()) < before, {
    message: "リサイズ後のvimが新しい桁数を返しませんでした",
  });
  await app.niwa.sendLine(tab.id, ":q!");
  expect(await app.niwa.echoAndWait(tab.id, "after-vim")).toContain("after-vim");
});
