// 設定で足すUI（ステータスバーの自作の表示・ホバーボタン・シェルプロファイル）をCLIから確かめる。
// 画面の見た目は確かめず、設定の関数が呼ばれること・CLIから見える一覧が設定どおりになることを見る

import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { js, launchApp, type TestApp, type TestConfig } from "../harness/app";
import { pickId } from "../harness/niwa";
import { testShellCommand } from "../harness/target";
import { waitFor } from "../harness/wait";

const isWindows = process.platform === "win32";
/** プロンプトに目印を出すシェル。プロファイルで起動したシェルかどうかを画面で見分ける */
const PROFILE_SHELL = isWindows
  ? "cmd.exe /k prompt e2e-profile$G"
  : "/usr/bin/env PS1=e2e-profile$ /bin/bash --noprofile --norc";

let app: TestApp;
let renderCountPath: string;

/** renderが呼ばれた回数（`COUNT`）をrenderCountPathへ書くシェルのコマンド */
let writeCount: { shell: string; command: string };

function config(root: string): TestConfig {
  renderCountPath = join(root, "render-count.txt");
  // PowerShellの`>`はUTF-16で書くため、Set-Contentで文字コードを決める
  writeCount = isWindows
    ? {
        shell: "powershell.exe -NoLogo -NoProfile",
        command: `Set-Content -LiteralPath '${renderCountPath.replaceAll("'", "''")}' -Value COUNT -Encoding ascii`,
      }
    : {
        shell: "/bin/sh",
        command: `printf COUNT > '${renderCountPath.replaceAll("'", `'\\''`)}'`,
      };
  return {
    statusBar: {
      right: [
        {
          id: "counter",
          // 呼ばれた回数をファイルへ書く。タブ変数へ書くとそれが次のrenderを呼び、止まらなくなる。
          // 設定ファイルはBunの外で評価されるので、書き込みはniwa.shell.runに任せる
          render: js(`async (_ctx, niwa) => {
            globalThis.__e2eRenders = (globalThis.__e2eRenders ?? 0) + 1;
            const count = globalThis.__e2eRenders;
            await niwa.shell.run(${JSON.stringify(writeCount.command)}.replace("COUNT", String(count)), {
              shell: ${JSON.stringify(writeCount.shell)},
            });
            return "renders " + count;
          }`),
        },
      ],
    },
    hoverButtons: [
      {
        position: "bottom-right",
        show: js(`(tab) => tab.vars["role"] === "hover"`),
        items: js(`() => [{ label: "e2e-button", run: () => {} }]`),
      },
    ],
    shell: {
      default: testShellCommand(),
      profiles: [{ id: "e2e-profile", name: "E2E Profile", command: PROFILE_SHELL }],
    },
  };
}

beforeAll(async () => {
  app = await launchApp({ config: (root) => config(root) });
});

afterAll(async () => {
  await app?.stop();
});

async function activeBoard() {
  const tree = await app.niwa.list();
  return tree.workspaces.find((w) => w.active)!.boards.find((b) => b.active)!;
}

function renderCount(): number {
  return existsSync(renderCountPath) ? Number(readFileSync(renderCountPath, "utf8")) : 0;
}

test("ステータスバーのrenderは起動時に呼ばれ、status-bar refreshで呼び直される", async () => {
  await waitFor(() => renderCount() > 0, { message: "renderが呼ばれませんでした" });
  // 起動直後の呼び出しが落ち着いてから数える
  // oxlint-disable-next-line landmines/no-fixed-sleep -- 起動時のrenderが何回で終わるかを、別プロセスのアプリは知らせない
  await Bun.sleep(500);
  const before = renderCount();
  await app.niwa.ok(["status-bar", "refresh", "--item", "counter"]);
  await waitFor(() => renderCount() > before, { message: "refreshでrenderが呼ばれませんでした" });
  const afterOne = renderCount();
  await app.niwa.ok(["status-bar", "refresh"]);
  await waitFor(() => renderCount() > afterOne, {
    message: "全体のrefreshでrenderが呼ばれませんでした",
  });
});

test("status-bar toggleでバーを隠して出せる", async () => {
  await app.niwa.ok(["status-bar", "toggle", "--visible", "off"]);
  await app.niwa.ok(["status-bar", "toggle", "--visible", "on"]);
  await app.niwa.ok(["status-bar", "toggle"]);
  await app.niwa.ok(["status-bar", "toggle"]);
});

test("ホバーボタンはshowがtrueを返すタブにだけ出て、tab hover listに並ぶ", async () => {
  const tabId = (await activeBoard()).tabs[0]!.id;
  expect(await app.niwa.ok(["tab", "hover", "list", "--tab", tabId])).toContain(
    "(no hover buttons)",
  );
  await app.niwa.ok(["tab", "var", "set", "--tab", tabId, "role", "hover"]);
  const listed = await waitFor(async () => {
    const out = await app.niwa.ok(["tab", "hover", "list", "--tab", tabId]);
    return out.includes("e2e-button") ? out : undefined;
  });
  expect(listed).toContain("bottom-right");
  await app.niwa.ok(["tab", "hover", "reveal", "--tab", tabId, "--position", "bottom-right"]);
  await app.niwa.ok(["tab", "hover", "hide", "--tab", tabId]);
});

test("shell-profile listに設定のプロファイルが並び、tab new --shellでそのシェルが開く", async () => {
  const listed = await app.niwa.ok(["shell-profile", "list"]);
  expect(listed).toContain("e2e-profile\tE2E Profile");
  const tileId = (await activeBoard()).tiles[0]!.id;
  const tabId = pickId(
    await app.niwa.ok(["tab", "new", "--tile", tileId, "--shell", "e2e-profile"]),
    "tab",
  );
  await app.niwa.waitForCapture(tabId, "e2e-profile");
  const result = await app.niwa.run(["tab", "new", "--tile", tileId, "--shell", "no-such-profile"]);
  expect(result.code).not.toBe(0);
});

test("statusBar: falseにするとstatus-barのコマンドはエラーになる", async () => {
  app.writeConfig({ ...config(app.root), statusBar: false });
  await waitFor(async () => (await app.niwa.run(["status-bar", "refresh"])).code !== 0, {
    message: "statusBar: falseが反映されませんでした",
  });
});
