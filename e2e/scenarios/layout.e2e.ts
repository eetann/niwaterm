// レイアウトプリセットの適用。全タブのPTYが起動し、commandが欠けずに流れ、
// 指定したディレクトリで開くこと。起動時レイアウトとして開き直したときも同じ

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { launchApp, type TestApp, waitForPersisted } from "../harness/app";
import { pickId } from "../harness/niwa";
import { cwdCommand, pickBracketed } from "../harness/shell";
import { waitFor } from "../harness/wait";

/** 流し込みで先頭や途中が欠けると一致しなくなる、長めの目印 */
const LONG_MARKER = `long-${"0123456789abcdefghij".repeat(12)}-end`;

let app: TestApp;
let baseDir: string;
let otherDir: string;

/** 打ち込んだ行と出力を区別できるよう、目印を`""`で分断したechoにする */
function echoSplit(marker: string): string {
  const half = Math.ceil(marker.length / 2);
  return `echo ${marker.slice(0, half)}""${marker.slice(half)}`;
}

beforeAll(async () => {
  app = await launchApp({
    config: (root) => {
      baseDir = join(root, "base");
      otherDir = join(root, "other");
      mkdirSync(baseDir);
      mkdirSync(otherDir);
      return {
        layouts: {
          e2e: {
            layout: {
              kind: "split",
              orientation: "vertical",
              first: {
                kind: "tile",
                // 2つ目のタブは背面に回る
                activeTab: 0,
                tabs: [
                  {
                    vars: { e2e: "front" },
                    command: `${echoSplit("layout-front")}\n${cwdCommand("CWD")}`,
                    focus: true,
                  },
                  { vars: { e2e: "back" }, command: echoSplit("layout-back") },
                ],
              },
              second: {
                kind: "split",
                orientation: "horizontal",
                first: {
                  kind: "tile",
                  tabs: [{ vars: { e2e: "cwd" }, cwd: otherDir, command: cwdCommand("CWD") }],
                },
                second: {
                  kind: "tile",
                  tabs: [{ vars: { e2e: "long" }, command: echoSplit(LONG_MARKER) }],
                },
              },
            },
          },
        },
      };
    },
  });
});

afterAll(async () => {
  await app?.stop();
});

/** プリセットのvarsで付けた目印から、今のタブのIDを引く */
async function tabsByRole(): Promise<Record<string, string>> {
  const tree = await app.niwa.list();
  const result: Record<string, string> = {};
  for (const tab of tree.workspaces.flatMap((w) => w.boards).flatMap((b) => b.tabs)) {
    const role = tab.vars["e2e"];
    if (role) result[role] = tab.id;
  }
  return result;
}

function samePath(actual: string, expected: string): boolean {
  const normalize = (path: string) => {
    const real = realpathSync.native(path);
    return process.platform === "win32" ? real.toLowerCase() : real;
  };
  return normalize(actual) === normalize(expected);
}

async function expectLayoutRan(): Promise<void> {
  const roles = await waitFor(
    async () => {
      const found = await tabsByRole();
      return Object.keys(found).length === 4 ? found : undefined;
    },
    { message: "プリセットのタブが揃いませんでした" },
  );
  // 背面のタブも含めて、全タブのPTYが起動してcommandが流れる
  const front = await app.niwa.waitForCapture(roles["front"]!, "layout-front");
  await app.niwa.waitForCapture(roles["back"]!, "layout-back");
  // 画面幅を超える行は折り返されて改行入りで取れるため、詰めてから探す
  await app.niwa.waitForCapture(roles["long"]!, (t) =>
    t.replaceAll("\n", "").includes(LONG_MARKER),
  );
  // cwdを書いていないタブは適用時の基準ディレクトリ、書いたタブはそのディレクトリで開く
  const frontText = await app.niwa.waitForCapture(roles["front"]!, (t) =>
    Boolean(pickBracketed(t, "CWD")),
  );
  expect(front).toContain("layout-front");
  expect(samePath(pickBracketed(frontText, "CWD")!, baseDir)).toBe(true);
  const cwdText = await app.niwa.waitForCapture(roles["cwd"]!, (t) =>
    Boolean(pickBracketed(t, "CWD")),
  );
  expect(samePath(pickBracketed(cwdText, "CWD")!, otherDir)).toBe(true);
}

test("layout applyで全タブのPTYが起動し、commandが欠けずに指定のディレクトリで流れる", async () => {
  const out = await app.niwa.ok(["layout", "apply", "e2e", "--cwd", baseDir, "--startup"]);
  pickId(out, "board");
  await expectLayoutRan();
});

test("起動時レイアウトのBoardは、再起動後もプリセットのcommandと基準ディレクトリで開き直す", async () => {
  await waitForPersisted(app, (text) => text.includes('"preset": "e2e"'));
  await app.restart();
  await expectLayoutRan();
});
