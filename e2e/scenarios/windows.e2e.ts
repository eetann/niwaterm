// Windows固有の不具合。ConPTYの種類と、WSLディストロをシェルにしたタブ
// （WSLの確認は、NIWA_E2E_WSL_DISTROでディストロを指定したときだけ行う）

import { afterAll, beforeAll, expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { launchApp, type TestApp } from "../harness/app";
import { pickId } from "../harness/niwa";
import { pickBracketed } from "../harness/shell";

const isWindows = process.platform === "win32";

/**
 * 確認に使うWSLディストロ。指定したときだけWSLの確認をする。WSLのタブを開いている最中に
 * WSLのサービスが落ちると、動いているWSLのプロセスが常用中のものも含めて全部止まるため、
 * 既定では触らない
 */
const wslDistro = isWindows ? process.env["NIWA_E2E_WSL_DISTRO"] : undefined;

let app: TestApp;

beforeAll(async () => {
  if (!isWindows) return;
  app = await launchApp({
    config: wslDistro
      ? {
          shell: { profiles: [{ id: "e2e-wsl", name: "WSL", command: `wsl.exe -d ${wslDistro}` }] },
        }
      : {},
  });
});

afterAll(async () => {
  await app?.stop();
});

async function firstTile() {
  return (await app.niwa.list()).workspaces[0]!.boards[0]!.tiles[0]!;
}

async function runAndPick(tabId: string, label: string, command: string): Promise<string> {
  await app.niwa.sendLine(tabId, command);
  const text = await app.niwa.waitForCapture(tabId, (t) => pickBracketed(t, label) !== undefined, {
    timeoutMs: 30_000,
  });
  return pickBracketed(text, label)!;
}

// OS標準のConPTY（conhost.exe）は子の出力を描き直してから流すため、OSC 133のプロンプトマークが
// ずれ、Kitty graphicsのAPCは捨てられる。同梱の新しいConPTY（OpenConsole.exe）が使われていること
// （docs/known-issues/windows-conpty-breaks-osc133-prompt-marks.md・windows-conpty-drops-kitty-graphics-apc.md）
test.skipIf(!isWindows)(
  "タブのシェルはOS標準のconhost.exeではなく、同梱のOpenConsole.exeの上で動く",
  async () => {
    const tile = await firstTile();
    const hosts = await runAndPick(
      tile.activeTabId,
      "HOST",
      `$pp = (Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId; $h = Get-CimInstance Win32_Process -Filter "ParentProcessId=$pp" | Where-Object { $_.Name -match 'conhost|OpenConsole' } | ForEach-Object Name; echo "HOST=[$($h -join ',')]"`,
    );
    expect(hosts.split(",")).toEqual(["OpenConsole.exe"]);
  },
);

test.skipIf(!wslDistro)(
  "WSLのタブへ渡したcommandの$展開が、bashへ届く前に既定シェルで潰れない",
  async () => {
    const tile = await firstTile();
    const tabId = pickId(
      await app.niwa.ok(["tab", "new", "--tile", tile.id, "--shell", "e2e-wsl"]),
      "tab",
    );
    // コマンドが終わるとタブが閉じるので、確認できるよう居座らせる
    await app.niwa.ok([
      "tab",
      "restart",
      "--tab",
      tabId,
      "--shell",
      "e2e-wsl",
      "--command",
      `printf 'LITERAL=[%s]\\n' '$HOME'; sleep 300`,
    ]);
    const text = await app.niwa.waitForCapture(tabId, "LITERAL=[", { timeoutMs: 30_000 });
    expect(text).toContain("LITERAL=[$HOME]");
    await app.niwa.ok(["tab", "close", "--tab", tabId]);
  },
);

test.skipIf(!wslDistro)("WSLのタブは、--cwdで渡したWindowsのディレクトリで開く", async () => {
  const tile = await firstTile();
  const dir = realpathSync.native(tmpdir());
  const tabId = pickId(
    await app.niwa.ok(["tab", "new", "--tile", tile.id, "--shell", "e2e-wsl", "--cwd", dir]),
    "tab",
  );
  const cwd = await runAndPick(tabId, "WSLCWD", `echo "WSLCWD=[$PWD]"`);
  // Windowsのパスのまま出させると、zshのechoがバックスラッシュをエスケープとして解釈して崩れる
  const expected = dir
    .replace(/^([A-Za-z]):/, (_match, drive: string) => `/mnt/${drive}`)
    .replaceAll("\\", "/");
  expect(cwd.toLowerCase()).toBe(expected.toLowerCase());
  await app.niwa.ok(["tab", "close", "--tab", tabId]);
});

test.skipIf(!wslDistro)(
  "WSLのタブが/mnt/c配下にいると、そこから開いたタブもホームに落ちずに同じディレクトリで開く",
  async () => {
    const tile = await firstTile();
    const source = pickId(
      await app.niwa.ok(["tab", "new", "--tile", tile.id, "--shell", "e2e-wsl"]),
      "tab",
    );
    // シェル統合を入れていないシェルでも今のディレクトリが伝わるよう、OSC 7を自分で出す
    await app.niwa.sendLine(
      source,
      `cd /mnt/c/Windows && printf '\\033]7;file://localhost/mnt/c/Windows\\033\\\\' && echo "MOVED=[$PWD]"`,
    );
    await app.niwa.waitForCapture(source, "MOVED=[/mnt/c/Windows]", { timeoutMs: 30_000 });
    await app.niwa.waitForTabVar(source, "cwd");
    const created = pickId(
      await app.niwa.ok(["tab", "new", "--tile", tile.id, "--shell", "e2e-wsl"]),
      "tab",
    );
    const cwd = await runAndPick(created, "INHERITED", `echo "INHERITED=[$PWD]"`);
    expect(cwd).toBe("/mnt/c/Windows");
    await app.niwa.ok(["tab", "close", "--tab", created]);
    await app.niwa.ok(["tab", "close", "--tab", source]);
  },
);
