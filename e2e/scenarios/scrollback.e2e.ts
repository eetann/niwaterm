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
});

test(
  "上限を超える大量の出力で古い行が刈り込まれても、画面は最新の行とプロンプトに追従する",
  async () => {
    const count = 20_000;
    await app.niwa.sendLine(tabId, numberedLinesCommand("bulk-", count));
    await app.niwa.waitForCapture(tabId, (t) => hasLine(t, `bulk-${count}`), {
      timeoutMs: 120_000,
    });
    // 出力が終わった後のプロンプトへ打ち込んだ内容も、画面に出る
    await app.niwa.echoAndWait(tabId, "after-bulk-output");
    const all = await app.niwa.ok(["tab", "capture", "--tab", tabId, "--scrollback"]);
    // 全部は残らない。刈り込みは上限を超えた時点で最古のページ（桁数次第で数百行）を丸ごと捨てるため、
    // 残る行数は上限を下回ることもある。バイト数上限の頭打ち（約900行）と区別できればよい
    expect(hasLine(all, "bulk-1")).toBe(false);
    expect(all.split("\n").length).toBeGreaterThan(SCROLLBACK / 2);
  },
  // oxlint-disable-next-line landmines/no-flake-masking -- 2万行の出力を待つ上限（120秒）が既定のテストの上限と同じなので、待てなかった理由を出せるように延ばす
  180_000,
);
