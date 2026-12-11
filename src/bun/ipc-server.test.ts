import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspaceManager, type WorkspaceManager } from "../core/workspace-manager";
import { APP_VARIANT } from "./app-variant.generated";
import { createIpcServer, type IpcServer } from "./ipc-server";

function createTestWorkspaceManager(): { mgr: WorkspaceManager } {
  const mgr = createWorkspaceManager({
    initialCols: 80,
    initialRows: 24,
    onDirty: () => {},
    onAllWorkspacesClosed: () => {},
    // webviewから実測サイズが届かないので、端末セッションが作られることはない
    createSession: () => {
      throw new Error("端末セッションは使わない");
    },
  });
  return { mgr };
}

describe("createIpcServer", () => {
  let dir: string;
  let socketPath: string;
  let server: IpcServer | null;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "niwaterm-ipc-test-"));
    socketPath = join(dir, "niwaterm.sock");
    server = null;
  });

  afterEach(async () => {
    server?.close();
    await rm(dir, { recursive: true, force: true });
  });

  test("/pingがok:true・pidを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    server = await createIpcServer(socketPath, mgr);
    const res = await fetch("http://localhost/ping", { unix: socketPath });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, pid: process.pid });
  });

  test("クエリ・ヘッダ・ボディをハンドラへ渡し、応答のステータスとヘッダを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    server = await createIpcServer(socketPath, mgr);
    const tabId = "tab 1/あ";
    const missing = await fetch(`http://localhost/tab-info?tabId=${encodeURIComponent(tabId)}`, {
      unix: socketPath,
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ ok: false, error: `tab not found: ${tabId}` });

    const rename = await fetch("http://localhost/rename-workspace", {
      unix: socketPath,
      method: "POST",
      headers: { "X-Niwaterm-Expected-App-Variant": APP_VARIANT },
      body: JSON.stringify({ workspaceId: mgr.getActiveWorkspaceId(), name: "仕事" }),
    });
    expect(rename.status).toBe(200);
    expect(rename.headers.get("x-niwaterm-app-variant")).toBe(APP_VARIANT);
    expect(mgr.listWorkspaces()[0]?.name).toBe("仕事");
  });

  test("スクリーンショットは画像のバイト列のまま返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tabId = mgr.newBrowserTab(mgr.getFocusedTileId() as string, "https://example.com");
    server = await createIpcServer(
      socketPath,
      mgr,
      undefined,
      undefined,
      {
        navigate: async () => ({ ok: true }),
        getText: async () => ({ ok: true, text: "" }),
        getHtml: async () => ({ ok: true, html: "" }),
        getUrl: async () => ({ ok: true, url: "https://example.com/" }),
      },
      async () => ({ ok: true, data: new Blob([new Uint8Array([0x89, 0xff, 0x00])]) }),
    );
    const res = await fetch(`http://localhost/browser-screenshot?tabId=${tabId}`, {
      unix: socketPath,
    });
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(await res.bytes()).toEqual(new Uint8Array([0x89, 0xff, 0x00]));
  });

  test("close()後はソケットファイルが消える", async () => {
    const { mgr } = createTestWorkspaceManager();
    server = await createIpcServer(socketPath, mgr);
    expect(existsSync(socketPath)).toBe(true);
    server.close();
    expect(existsSync(socketPath)).toBe(false);
  });

  test("stale（プロセスが生きていない）ソケットファイルが残っていても起動できる", async () => {
    await writeFile(socketPath, "");
    const { mgr } = createTestWorkspaceManager();
    server = await createIpcServer(socketPath, mgr);
    const res = await fetch("http://localhost/ping", { unix: socketPath });
    expect(res.status).toBe(200);
  });

  test("既に別プロセスが同じソケットで生きている場合は例外を投げる", async () => {
    const { mgr } = createTestWorkspaceManager();
    server = await createIpcServer(socketPath, mgr);
    await expect(createIpcServer(socketPath, mgr)).rejects.toThrow();
  });
});
