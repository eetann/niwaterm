// 設定の一部が誤っていても、残りの設定は効いたままにする。1箇所の誤りでprefixやテーマまで
// 既定値に落ちると、設定を直すための操作すら効かなくなる

import { afterAll, beforeAll, expect, test } from "bun:test";
import { js, launchApp, type TestApp } from "../harness/app";

let app: TestApp;

beforeAll(async () => {
  app = await launchApp({
    config: {
      terminal: { scrollback: 3456 },
      appearance: { fontSize: "not-a-number" },
      keybindings: js(`(niwa) => {
        niwa.keybind("z", () => {}, { description: "registered-before-throw" });
        throw new Error("e2e: keybindings threw");
      }`),
    },
  });
});

afterAll(async () => {
  await app?.stop();
});

test("値の誤った項目だけが既定値になり、他の項目は効く", async () => {
  const shown = await app.niwa.ok(["config", "show"]);
  expect(shown).toMatch(/scrollback\s+3456\b/);
  expect(shown).toContain("[無視した設定]");
  expect(shown).toContain("fontSize");
});

test("keybindingsの関数が途中で例外を投げても、それまでの登録は残りアプリも動く", async () => {
  expect(await app.niwa.ok(["keybind", "list"])).toContain("registered-before-throw");
  const tabId = (await app.niwa.list()).workspaces[0]!.boards[0]!.tabs[0]!.id;
  await app.niwa.echoAndWait(tabId, "after-throwing-keybindings");
});
