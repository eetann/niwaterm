import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchApp, type TestApp } from "../harness/app";
import { waitFor } from "../harness/wait";

let app: TestApp;

beforeAll(async () => {
  app = await launchApp({ config: { terminal: { scrollback: 3000 } } });
});

afterAll(async () => {
  await app?.stop();
});

test("起動時に設定ディレクトリの設定を読む", async () => {
  const shown = await app.niwa.ok(["config", "show"]);
  expect(shown).toContain(app.configDir);
  expect(shown).toMatch(/scrollback\s+3000\b/);
});

test("設定ファイルを書き換えると再起動せずに反映される", async () => {
  app.writeConfig({ terminal: { scrollback: 4321 } });
  await waitFor(async () => /scrollback\s+4321\b/.test(await app.niwa.ok(["config", "show"])), {
    message: "書き換えた設定が反映されませんでした",
  });
});

test("壊れた設定を書いても直前の設定のまま動き続ける", async () => {
  app.writeConfig({ terminal: { scrollback: "not-a-number" } });
  const shown = await waitFor(
    async () => {
      const text = await app.niwa.ok(["config", "show"]);
      return /\[(読み込みエラー|無視した設定)\]/.test(text) ? text : undefined;
    },
    { message: "設定の誤りが報告されませんでした" },
  );
  expect(shown).toContain("scrollback");
  const tabId = (await app.niwa.list()).workspaces[0]!.boards[0]!.tabs[0]!.id;
  await app.niwa.echoAndWait(tabId, "after-broken-config");
});
