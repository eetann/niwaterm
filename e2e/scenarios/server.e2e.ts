// `niwa server status` / `stop` / `kill`と、古いサーバーの入れ替え。サーバーを止める・強制終了・入れ替えた後に、
// タブのプロセスや古いサーバーが残らないこと。サーバーを止めるテストがあるので、テストごとにインスタンスを立てる

import { afterEach, expect, test } from "bun:test";
import { utimesSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { launchApp, type TestApp } from "../harness/app";
import { resolveLauncher } from "../harness/target";
import { pickBracketed, spawnChildAndReportCommand } from "../harness/shell";
import { waitFor } from "../harness/wait";

const LABEL = "PIDS";

let app: TestApp | undefined;

afterEach(async () => {
  await app?.stop();
  app = undefined;
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function firstTab(a: TestApp): Promise<string> {
  return (await a.niwa.list()).workspaces[0]!.boards[0]!.tabs[0]!.id;
}

/** タブで子プロセスを起こし、シェルと子のPIDを返す。Unixでは、SIGHUPを無視する子も足す */
async function startChildren(a: TestApp, tabId: string): Promise<number[]> {
  const command =
    process.platform === "win32"
      ? spawnChildAndReportCommand(LABEL)
      : `sleep 300 & a=\${!}; sh -c "trap '' HUP; exec sleep 300" & echo "${LABEL}=[$$,$a,\${!}]"; wait`;
  await a.niwa.sendLine(tabId, command);
  const text = await a.niwa.waitForCapture(tabId, (t) => pickBracketed(t, LABEL) !== undefined, {
    timeoutMs: 30_000,
  });
  const pids = pickBracketed(text, LABEL)!.split(",").map(Number);
  for (const pid of pids) expect(isAlive(pid)).toBe(true);
  return pids;
}

async function expectAllStopped(pids: number[]): Promise<void> {
  await waitFor(() => pids.every((pid) => !isAlive(pid)), {
    timeoutMs: 20_000,
    message: `サーバーを止めた後もプロセスが残っています: ${pids.filter(isAlive).join(",")}`,
  });
}

test("server statusが動いているサーバーとGUIの接続を出す", async () => {
  app = await launchApp();
  const text = await app.niwa.ok(["server", "status"]);
  expect(text).toMatch(/^running \(pid \d+, /);
  expect(text).toContain("gui (gui features)");
  const status = JSON.parse(await app.niwa.ok(["server", "status", "--json"])) as {
    terminals: number;
    stateDir: string;
  };
  expect(status.terminals).toBeGreaterThanOrEqual(1);
  expect(status.stateDir).toBe(app.stateDir);
});

test("server stopでサーバーが止まり、タブのプロセスも終わる", async () => {
  app = await launchApp();
  const pids = await startChildren(app, await firstTab(app));
  expect(await app.niwa.ok(["server", "stop"])).toMatch(/^stopped \(pid \d+\)/);
  await expectAllStopped(pids);
  expect((await app.niwa.run(["server", "status"])).code).toBe(1);
  // もう一度止めても失敗にしない
  expect(await app.niwa.ok(["server", "stop"])).toContain("not running");
});

test("server killでサーバーを強制終了しても、タブのプロセスが残らない", async () => {
  app = await launchApp();
  const pids = await startChildren(app, await firstTab(app));
  expect(await app.niwa.ok(["server", "kill"])).toMatch(/^killed \(pid \d+\)/);
  await expectAllStopped(pids);
  expect((await app.niwa.run(["server", "status"])).code).toBe(1);
  expect(await app.niwa.ok(["server", "kill"])).toContain("not running");
});

/** 親子関係（pid→親のpid）。Windowsは`Win32_Process`、macOSは`ps`から読む */
async function parentsOf(): Promise<Map<number, number>> {
  const argv =
    process.platform === "win32"
      ? [
          "powershell.exe",
          "-NoProfile",
          "-Command",
          'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }',
        ]
      : ["ps", "-A", "-o", "pid=,ppid="];
  const proc = Bun.spawn(argv, { stdout: "pipe", stderr: "ignore", windowsHide: true });
  const text = await new Response(proc.stdout).text();
  await proc.exited;
  const parents = new Map<number, number>();
  for (const line of text.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (pid && ppid !== undefined) parents.set(pid, ppid);
  }
  return parents;
}

/** `root`の子孫のうち、`keep`とその子孫を除いたもの（`root`を含む） */
function treeWithout(parents: Map<number, number>, root: number, keep: number): number[] {
  const children = new Map<number, number[]>();
  for (const [pid, ppid] of parents) children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  const out: number[] = [];
  const walk = (pid: number) => {
    if (pid === keep) return;
    out.push(pid);
    for (const child of children.get(pid) ?? []) walk(child);
  };
  walk(root);
  return out;
}

const serverExe = join(
  dirname(resolveLauncher()),
  process.platform === "win32" ? "niwaterm-server.exe" : "niwaterm-server",
);
if (!existsSync(serverExe)) console.warn(`${serverExe}が無いので、入れ替えの確認を飛ばします`);

test.skipIf(!existsSync(serverExe))(
  "アプリを更新する前のサーバーが残っていたら、止めて新しいサーバーで起動し直す",
  async () => {
    app = await launchApp();
    const before = JSON.parse(await app.niwa.ok(["server", "status", "--json"])) as { pid: number };
    // GUIだけを落とし、サーバーを残す（「サーバーを残す」で閉じたのと同じ）
    for (const pid of treeWithout(await parentsOf(), app.pid, before.pid)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
    expect(isAlive(before.pid)).toBe(true);
    // アプリを更新した代わりに、サーバーの実行ファイルの更新時刻を変える
    const now = new Date();
    utimesSync(serverExe, now, now);
    await app.restart();
    const after = JSON.parse(await app.niwa.ok(["server", "status", "--json"])) as { pid: number };
    expect(after.pid).not.toBe(before.pid);
    await waitFor(() => !isAlive(before.pid), { message: "古いサーバーが残っています" });
  },
);
