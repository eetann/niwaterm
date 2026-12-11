// スクロールバック。設定した行数まで遡れること（libghostty-vtのバイト数上限で約900行に
// 頭打ちにならない）と、上限を超える大量の出力で古い行が刈り込まれても画面が最新の行に追従すること

import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchApp, type TestApp } from "../harness/app";
import { numberedLinesCommand } from "../harness/shell";

const SCROLLBACK = 3000;

let app: TestApp;
let tabId: string;

beforeAll(async () => {
  app = await launchApp({ config: { terminal: { scrollback: SCROLLBACK } } });
  tabId = (await app.niwa.list()).workspaces[0]!.boards[0]!.tabs[0]!.id;
});

afterAll(async () => {
  await app?.stop();
});

function hasLine(text: string, line: string): boolean {
  return text.split("\n").some((l) => l.trimEnd() === line);
}

test("設定した行数（バイト数の既定上限を超える量）まで遡れる", async () => {
  const count = 2500;
  await app.niwa.sendLine(tabId, numberedLinesCommand("row-", count));
  await app.niwa.waitForCapture(tabId, (t) => hasLine(t, `row-${count}`), { timeoutMs: 60_000 });
  const all = await app.niwa.ok(["tab", "capture", "--tab", tabId, "--scrollback"]);
  expect(hasLine(all, "row-1")).toBe(true);
  expect(hasLine(all, `row-${count}`)).toBe(true);
}, 90_000);

test("上限を超える大量の出力で古い行が刈り込まれても、画面は最新の行とプロンプトに追従する", async () => {
  const count = 20_000;
  await app.niwa.sendLine(tabId, numberedLinesCommand("bulk-", count));
  await app.niwa.waitForCapture(tabId, (t) => hasLine(t, `bulk-${count}`), {
    timeoutMs: 120_000,
  });
  // 出力が終わった後のプロンプトへ打ち込んだ内容も、画面に出る
  await app.niwa.echoAndWait(tabId, "after-bulk-output");
  const all = await app.niwa.ok(["tab", "capture", "--tab", tabId, "--scrollback"]);
  // 刈り込みはページ単位なので上限ちょうどにはならないが、全部は残らない
  expect(hasLine(all, "bulk-1")).toBe(false);
  expect(all.split("\n").length).toBeGreaterThan(SCROLLBACK);
}, 180_000);
