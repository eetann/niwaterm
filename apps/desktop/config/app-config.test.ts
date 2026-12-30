import { expect, test } from "nsh/test";
import { createAppConfig } from "./app-config";

/** file: URLをパスへ（Windowsは`/C:/...`の先頭の`/`を落とす） */
function toPath(url: URL): string {
  const p = decodeURIComponent(url.pathname);
  return /^\/[A-Za-z]:/u.test(p) ? p.slice(1) : p;
}

function fixtureDir(name: string): string {
  return toPath(new URL(`./fixtures/${name}`, import.meta.url));
}

const packageEntry = toPath(new URL("../../../packages/config/src/index.ts", import.meta.url));

test("OSで見つけたシェルが、後から届いてもプロファイルに並ぶ", async () => {
  const detected = Promise.resolve([
    { id: "powershell", name: "PowerShell", command: "powershell.exe -NoLogo" },
    { id: "wsl-NixOS", name: "WSL: NixOS", command: "wsl.exe -d NixOS" },
  ]);
  const config = createAppConfig({
    server: async () => null,
    platform: "win32",
    configDir: "",
    packageEntry: null,
    getShellRunEnv: () => ({}),
    detectShellProfiles: () => detected,
  });
  // 設定の側が先に待ち始めているので、ここへ進んだ時点で反映されている
  await detected;
  expect(config.resolved().shellProfiles.map((p) => p.id)).toEqual(["powershell", "wsl-NixOS"]);
});

test("設定の関数はサーバーへ頼み、部品の値はサーバーから受け取る", async () => {
  const calls: Array<{ method: string; params: unknown }> = [];
  const config = createAppConfig({
    platform: "linux",
    configDir: fixtureDir("reload"),
    packageEntry,
    getShellRunEnv: () => ({}),
    fileExists: () => true,
    server: async (method, params) => {
      calls.push({ method, params });
      return null;
    },
  });
  const stop = config.watch();
  const entry = config.resolved().keybindings.bindings?.["r"];
  const ref = typeof entry === "object" && entry !== null && "id" in entry ? entry : null;
  await config.resolved().runKeybindHandler(String(ref?.id));
  // GUIの設定VMでは動かさない（動けばniwa.reloadConfigで読み直して解決結果が変わる）
  expect(calls).toEqual([
    { method: "config.keybind.run", params: { table: "bindings", key: "r" } },
  ]);

  const received: unknown[] = [];
  const handle = config.createStatusBar(config.resolved(), {
    send: (windowId, values) => received.push([windowId, values]),
    homeDirOf: () => "/home",
    hidden: false,
  });
  handle.update("main", {
    windowId: "main",
    workspaceId: "w",
    workspaceName: "W",
    boardId: null,
    boardName: null,
    tabId: null,
    cwd: undefined,
    vars: {},
    tabName: undefined,
  });
  expect(calls.map((c) => c.method).slice(1)).toEqual([
    "config.component.setHidden",
    "config.component.update",
    "config.component.resend",
  ]);
  await config.serverHandlers["gui.component.values"]?.({
    kind: "statusBar",
    windowId: "main",
    values: { "right-0": { text: "x" } },
  });
  expect(received).toEqual([["main", { "right-0": { text: "x" } }]]);
  stop();
});
