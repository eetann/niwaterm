// タブ・niwa.shell.runへ、niwatermを起動した側の環境変数が漏れないこと。
// 起動元がtmux・AIエージェント・別のniwatermのタブだと、タブのシェルやその中のツールが
// 自分はそれらの中にいると誤認する

import { afterAll, beforeAll, expect, test } from "bun:test";
import { js, launchApp, type TestApp } from "../harness/app";
import { bellCommand, envValueCommand, pickBracketed, setEnvNamesCommand } from "../harness/shell";

/** 起動元のターミナル・エージェント・niwatermのタブから付いてきうる変数 */
const LEAKED_ENV: Record<string, string> = {
  TMUX: "/tmp/tmux-1000/default,1234,0",
  TMUX_PANE: "%1",
  NIWATERM_APP_NAME: "niwaterm-leaked",
  NIWATERM_TAB_ID: "tab-leaked",
  CLAUDECODE: "1",
  CLAUDE_CODE_ENTRYPOINT: "cli",
  CODEX_THREAD_ID: "leaked",
  AI_AGENT: "leaked",
};
const LEAKED = Object.keys(LEAKED_ENV);
/** 漏れ止めの対象ではない変数。こちらは引き継がれるのが正しい */
const PASSTHROUGH = "NIWA_E2E_PASSTHROUGH";

let app: TestApp;

beforeAll(async () => {
  const shellRunCommand = setEnvNamesCommand("SHELLRUN", [...LEAKED, PASSTHROUGH]);
  app = await launchApp({
    env: {
      ...LEAKED_ENV,
      [PASSTHROUGH]: "kept",
      // macOSのアプリはロケールの変数なしで起動されるため、無い状態を作る
      LANG: undefined,
      LC_ALL: undefined,
      LC_CTYPE: undefined,
    },
    config: {
      keybindings: js(`(niwa) => {
        niwa.on("bell", async (event) => {
          const result = await niwa.shell.run(${JSON.stringify(shellRunCommand)});
          niwa.tab.var.set(event.tabId, "shell_run_env", result.stdout.trim() || ("exit=" + result.exitCode + " " + result.stderr));
        });
      }`),
    },
  });
});

afterAll(async () => {
  await app?.stop();
});

async function firstTabId(): Promise<string> {
  return (await app.niwa.list()).workspaces[0]!.boards[0]!.tabs[0]!.id;
}

function names(value: string): string[] {
  return value.split(",").filter(Boolean).sort();
}

async function runAndPick(tabId: string, label: string, command: string): Promise<string> {
  await app.niwa.sendLine(tabId, command);
  const text = await app.niwa.waitForCapture(tabId, (t) => pickBracketed(t, label) !== undefined);
  return pickBracketed(text, label)!;
}

test("起動元のtmux・AIエージェント・niwatermの変数がタブのシェルへ漏れない", async () => {
  const tabId = await firstTabId();
  const found = await runAndPick(
    tabId,
    "TABENV",
    setEnvNamesCommand("TABENV", [...LEAKED, PASSTHROUGH]),
  );
  // NIWATERM_TAB_IDはタブ自身のIDで注入し直される
  expect(names(found)).toEqual(["NIWATERM_TAB_ID", PASSTHROUGH].sort());
  expect(await runAndPick(tabId, "TABID", envValueCommand("TABID", "NIWATERM_TAB_ID"))).toBe(tabId);
});

test("niwa.shell.runの子シェルは起動元のNIWATERM_TAB_IDなどを引き継がない", async () => {
  const tabId = await firstTabId();
  await app.niwa.sendLine(tabId, bellCommand());
  const value = await app.niwa.waitForTabVar(tabId, "shell_run_env");
  const found = pickBracketed(value, "SHELLRUN");
  expect(found, value).toBeDefined();
  expect(names(found!)).toEqual([PASSTHROUGH]);
});

test.skipIf(process.platform !== "darwin")(
  "ロケールの変数なしで起動されても、タブのシェルにはLANGが入る",
  async () => {
    const tabId = await firstTabId();
    const lang = await runAndPick(tabId, "TABLANG", envValueCommand("TABLANG", "LANG"));
    expect(lang).toMatch(/UTF-8/);
  },
);
