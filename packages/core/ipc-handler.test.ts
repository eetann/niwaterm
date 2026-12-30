import { captureConsoleError, describe, expect, test } from "./testing";
import type { LayoutsConfig } from "@niwaterm/config";
import { BUILTIN_LAYOUT_DESCRIPTIONS } from "./builtin-layouts";
import type { KeybindingsConfig } from "@niwaterm/config";
import type { BrowserBridge } from "./browser-bridge";
import {
  type CaptureScreenshot,
  createIpcHandler,
  type IpcHandler,
  GuiUnavailableError,
  type IpcHandlerDeps,
  parseCaptureLines,
  type StatusBarOps,
} from "./ipc-handler";
import type { TerminalSession, TerminalSessionOptions } from "./terminal-session";
import { buildKeybindList } from "./keybind-list";
import { listLeaves, type TileLeaf, type TileSplit } from "./tile-layout";
import { createWindowManager } from "./window-manager";
import { createWorkspaceManager, type WorkspaceManager } from "./workspace-manager";

const APP_VARIANT = "niwaterm-test";
const PID = 1234;

/** プロジェクトローカル設定のlayouts。キーはプロジェクトルート */
const projects = new Map<string, LayoutsConfig>();

const UNAVAILABLE_BROWSER_BRIDGE: BrowserBridge = {
  navigate: async () => ({ ok: false, error: "browser bridge not available" }),
  reload: async () => ({ ok: false, error: "browser bridge not available" }),
  getText: async () => ({ ok: false, error: "browser bridge not available" }),
  getHtml: async () => ({ ok: false, error: "browser bridge not available" }),
  getUrl: async () => ({ ok: false, error: "browser bridge not available" }),
};

/** 直近のserveが作ったハンドラ。requestはこれへ送る */
let handler: IpcHandler | null = null;

/** CLIからのリクエストを受け付けられる状態にする。省略した引数は何もしない既定値になる */
function serve(
  workspaceManager: WorkspaceManager,
  getCustomViews: IpcHandlerDeps["getCustomViews"] = () => [],
  activateWindow: IpcHandlerDeps["activateWindow"] = () => {},
  browserBridge: BrowserBridge = UNAVAILABLE_BROWSER_BRIDGE,
  captureScreenshot: CaptureScreenshot | null = createFakeCaptureScreenshot(),
  getShellProfiles: IpcHandlerDeps["getShellProfiles"] = () => [],
  getLayouts: () => LayoutsConfig = () => ({}),
  increaseFontSize: IpcHandlerDeps["increaseFontSize"] = () => 0,
  decreaseFontSize: () => number = () => 0,
  resetFontSize: () => number = () => 0,
  sendNotification: IpcHandlerDeps["sendNotification"] = () => {},
  getKeybindings: () => KeybindingsConfig = () => ({}),
  getConfigSummary: IpcHandlerDeps["getConfigSummary"] = () => ({
    configFile: "",
    configFileLoaded: false,
    loadError: null,
    diagnostics: [],
    sections: [],
  }),
  windowOps: IpcHandlerDeps["windowOps"] = {
    newWindow: () => null,
    closeWindow: () => false,
    listWindows: () => [],
    windowIdOfTab: () => null,
    managerOf: () => workspaceManager,
  },
  setSidebarView: IpcHandlerDeps["setSidebarView"] = () => {},
  listHoverButtons: IpcHandlerDeps["listHoverButtons"] = async () => [],
  revealHoverButton: IpcHandlerDeps["revealHoverButton"] = () => {},
  statusBarOps: StatusBarOps = {
    refresh: () => ({ ok: false, error: "status bar is not available" }),
    toggle: () => ({ ok: false, error: "status bar is not available" }),
  },
): void {
  handler = createIpcHandler({
    appVariant: APP_VARIANT,
    pid: PID,
    workspaceManager,
    getCustomViews,
    activateWindow,
    browserBridge,
    captureScreenshot,
    getShellProfiles,
    getLayoutSource: () => ({
      global: getLayouts(),
      resolveProjectRoot: async (cwd) => (cwd !== undefined && projects.has(cwd) ? cwd : null),
      loadProjectLayouts: async (root) => projects.get(root) ?? {},
    }),
    increaseFontSize,
    decreaseFontSize,
    resetFontSize,
    sendNotification,
    listKeybindings: () => buildKeybindList(getKeybindings()),
    getConfigSummary,
    windowOps,
    setSidebarView,
    listHoverButtons,
    revealHoverButton,
    statusBarOps,
  });
}

interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

/** fetchと同じ感覚でハンドラへ1リクエスト送る */
async function request(url: string, opts: RequestOptions = {}) {
  if (!handler) throw new Error("serveを先に呼ぶ");
  const [path = "", search = ""] = url.split("?");
  const query: Record<string, string> = {};
  for (const pair of search.split("&").filter((p) => p !== "")) {
    const [key = "", value = ""] = pair.split("=");
    query[decodeURIComponent(key)] = decodeURIComponent(value);
  }
  const res = await handler({
    method: opts.method ?? "GET",
    path,
    query,
    headers: opts.headers ?? {},
    body: opts.body ?? "",
  });
  const text = () => (typeof res.body === "string" ? res.body : new TextDecoder().decode(res.body));
  return {
    status: res.status,
    headers: { get: (name: string) => res.headers[name] ?? null },
    text: async () => text(),
    // oxlint-disable-next-line typescript/no-explicit-any -- 応答の形はテストごとに違う
    json: async (): Promise<any> => JSON.parse(text()),
  };
}

/**
 * PTY起動はwebview側の実測cols/rowsが届く（handleResize）まで保留される設計。
 * テストではcreateTestWorkspaceManager/split-tile/new-tab等の直後にこれを呼び、pending中の
 * 全タブへダミーのcols/rowsを送ってPTY起動を確定させる
 */
function resolvePending(mgr: WorkspaceManager, cols = 80, rows = 24): void {
  for (const entry of mgr.snapshot().workspaces) {
    for (const board of entry.boards) {
      for (const leaf of listLeaves(board.layout)) {
        for (const tabId of leaf.tabIds) {
          mgr.handleResize(tabId, cols, rows, 8, 18);
        }
      }
    }
  }
}

function createFakeBrowserBridge(overrides: Partial<BrowserBridge> = {}): BrowserBridge {
  return {
    navigate: overrides.navigate ?? (async () => ({ ok: true })),
    reload: overrides.reload ?? (async () => ({ ok: true })),
    getText: overrides.getText ?? (async () => ({ ok: true, text: "fake-text" })),
    getHtml: overrides.getHtml ?? (async () => ({ ok: true, html: "<html></html>" })),
    getUrl: overrides.getUrl ?? (async () => ({ ok: true, url: "https://example.com/" })),
  };
}

function createFakeCaptureScreenshot(impl?: CaptureScreenshot): CaptureScreenshot {
  return impl ?? (async () => ({ ok: true, data: new TextEncoder().encode("fake-png-bytes") }));
}

function createTestWorkspaceManager(): {
  mgr: WorkspaceManager;
  writes: (string | Uint8Array)[][];
  sessionOpts: TerminalSessionOptions[];
  captureFiles: Map<string, Uint8Array>;
} {
  const captureFiles = new Map<string, Uint8Array>();
  const writes: (string | Uint8Array)[][] = [];
  const sessionOpts: TerminalSessionOptions[] = [];
  let sessionCount = 0;
  const createSession = (opts: TerminalSessionOptions): TerminalSession => {
    sessionOpts.push(opts);
    const record: (string | Uint8Array)[] = [];
    writes.push(record);
    const index = sessionCount++;
    return {
      write: (data) => record.push(data),
      runCommandWhenReady: (command) => record.push(command),
      paste: () => {},
      mouseEvent: () => {},
      resize: () => false,
      setCellSize: () => {},
      setMaxScrollback: () => {},
      scroll: () => {},
      scrollToTop: () => {},
      scrollToBottom: () => {},
      jumpPrompt: () => false,
      renderState: () => ({
        kind: "terminal",
        html: "",
        cursorX: 0,
        cursorY: 0,
        cursorVisible: true,
        cursorShape: "block",
        viewportPinned: true,
        viewportOffset: 0,
        mouseTracking: false,
        mouseAnyMotion: false,
        mouseShape: "text",
        renderHeld: false,
        paletteCss: null,
        copyMode: null,
        kittyPlacements: [],
        kittyImages: [],
      }),
      dumpText: (opts?: { lines?: number | "all" }) =>
        opts?.lines === undefined ? `screen-text-${index}` : `screen-text-${index}:${opts.lines}`,
      getRunningCommand: () => null,
      showNotice: () => {},
      setCallbacks: () => {},
      isCopyMode: () => false,
      enterCopyMode: () => {},
      exitCopyMode: () => {},
      handleCopyModeKey: () => false,
      dispose: () => {},
    };
  };
  const mgr = createWorkspaceManager({
    initialCols: 80,
    initialRows: 24,
    onDirty: () => {},
    onAllWorkspacesClosed: () => {},
    createSession,
    popupCaptureFiles: {
      pathFor: (tabId) => `/tmp/${tabId}.out`,
      take(path) {
        const bytes = captureFiles.get(path) ?? null;
        captureFiles.delete(path);
        return bytes;
      },
    },
  });
  // 初期タブのPTY起動はwebview側の実測cols/rowsが届くまで保留される。
  // このテストダブルでは即座に確定させ、以降のテストがsessionOpts/writesを同期的に検証できるようにする
  resolvePending(mgr);
  return { mgr, writes, sessionOpts, captureFiles };
}

describe("共通", () => {
  test("/pingがok:true・pidを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);
    const res = await request("/ping");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, pid: PID });
  });

  test("応答に自インスタンスのアプリ名ヘッダを付ける", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);
    const res = await request("/ping");
    expect(res.headers.get("x-niwaterm-app-variant")).toBe(APP_VARIANT);
  });

  test("狙っているアプリ名が自インスタンスと違えば処理せず421を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);
    const before = mgr.listWorkspaces().length;
    const res = await request("/new-workspace", {
      method: "POST",
      headers: { "x-niwaterm-expected-app-variant": `not-${APP_VARIANT}` },
      body: "{}",
    });
    expect(res.status).toBe(421);
    expect(res.headers.get("x-niwaterm-app-variant")).toBe(APP_VARIANT);
    expect(mgr.listWorkspaces()).toHaveLength(before);
  });

  test("狙っているアプリ名が自インスタンスと同じなら通常どおり処理する", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);
    const res = await request("/ping", {
      headers: { "x-niwaterm-expected-app-variant": APP_VARIANT },
    });
    expect(res.status).toBe(200);
  });
});

describe("GET /list", () => {
  test("workspace/tile/tabの構造をそのまま返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const firstTileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    mgr.splitTile(firstTileId, "vertical");
    serve(mgr);

    const res = await request("/list");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { workspaces: unknown[] };
    expect(body.workspaces.length).toBe(1);
    expect(body.workspaces[0]).toMatchObject({
      workspaceId: mgr.snapshot().activeWorkspaceId,
      active: true,
      boards: [expect.objectContaining({ layout: mgr.snapshot().workspace.board!.layout })],
    });
  });
});

describe("GET /resolve-target", () => {
  test("tabIdを渡すと、そのタブの所属ワークスペース・Board・タイルを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const workspaceId = mgr.listWorkspaces()[0]?.workspaceId as string;
    const boardId = mgr.listWorkspaces()[0]?.activeBoardId as string;
    const firstTileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const firstTabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    // 分割してフォーカスを移し、「フォーカス中タイル」と「呼び出し元タブのタイル」をずらす
    mgr.splitTile(firstTileId, "vertical");
    serve(mgr);

    const res = await request(`/resolve-target?tabId=${firstTabId}`, {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      workspaceId,
      boardId,
      tileId: firstTileId,
      tabId: firstTabId,
      popup: false,
    });
    expect(mgr.getFocusedTileId()).not.toBe(firstTileId);
  });

  test("tabId未指定はアクティブなワークスペースのフォーカス中タイル・アクティブタブを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const workspaceId = mgr.listWorkspaces()[0]?.workspaceId as string;
    const boardId = mgr.listWorkspaces()[0]?.activeBoardId as string;
    const firstTileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const split = mgr.splitTile(firstTileId, "vertical");
    serve(mgr);

    const res = await request("/resolve-target");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      workspaceId,
      boardId,
      tileId: split?.tileId,
      tabId: split?.tabId,
      popup: false,
    });
  });

  test("存在しないtabIdは404にせずフォーカス中タイル・アクティブタブへフォールバックする", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    serve(mgr);

    const res = await request("/resolve-target?tabId=not-found", {});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, tileId, tabId });
  });

  test("ポップアップのタブはtabIdをそのまま返し、タイルはフォーカス中タイルへ落ちる", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const popupTabId = mgr.openPopup() as string;
    serve(mgr);

    const res = await request(`/resolve-target?tabId=${popupTabId}`, {});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, tileId, tabId: popupTabId, popup: true });
  });

  test("非アクティブなワークスペースのtabIdでも、そのタブ側のワークスペースを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const firstWorkspaceId = mgr.listWorkspaces()[0]?.workspaceId as string;
    const firstTabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    const secondWorkspaceId = mgr.newWorkspace();
    serve(mgr);

    const res = await request(`/resolve-target?tabId=${firstTabId}`, {});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, workspaceId: firstWorkspaceId });
    expect(mgr.getActiveWorkspaceId()).toBe(secondWorkspaceId);
  });
});

describe("GET /tab-info", () => {
  test("タブの所在と名前を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const workspaceId = mgr.listWorkspaces()[0]?.workspaceId as string;
    const boardId = mgr.listWorkspaces()[0]?.activeBoardId as string;
    const leaf = mgr.snapshot().workspace.board!.layout as TileLeaf;
    serve(mgr);

    const res = await request(`/tab-info?tabId=${leaf.activeTabId}`, {});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      workspace: { id: workspaceId },
      board: { id: boardId },
      tile: { id: leaf.id, name: null },
      tab: { id: leaf.activeTabId, name: null },
    });
  });

  test("ポップアップのタブはtileをnullで返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const popupTabId = mgr.openPopup() as string;
    serve(mgr);

    const res = await request(`/tab-info?tabId=${popupTabId}`, {});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, tile: null, tab: { id: popupTabId } });
  });

  test("存在しないtabIdはフォールバックせず404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/tab-info?tabId=not-found");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "tab not found: not-found" });
  });
});

describe("POST /send-keys", () => {
  test("literalと特殊キー名混在をバイト列に変換してPTYへ書き込む", async () => {
    const { mgr, writes } = createTestWorkspaceManager();
    const tabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    serve(mgr);

    const res = await request("/send-keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId, keys: ["ls -la", "Enter"] }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(writes[0]).toEqual(["ls -la\r"]);
  });

  test("存在しないtabIdは404を返しhandleInputは呼ばれない", async () => {
    const { mgr, writes } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/send-keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: "not-found", keys: ["Enter"] }),
    });

    expect(res.status).toBe(404);
    expect((await res.json()) as { ok: boolean }).toMatchObject({ ok: false });
    expect(writes[0]).toEqual([]);
  });

  test("不正なボディ（keysが空配列/未指定）は400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    serve(mgr);

    const res = await request("/send-keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId, keys: [] }),
    });

    expect(res.status).toBe(400);
  });
});

describe("parseCaptureLines", () => {
  test("未指定はundefined、allと正の整数はそのまま解釈する", () => {
    expect(parseCaptureLines(undefined)).toBeUndefined();
    expect(parseCaptureLines("all")).toBe("all");
    expect(parseCaptureLines("30")).toBe(30);
  });

  test("0・負数・小数・数字以外はnull", () => {
    for (const raw of ["0", "-1", "1.5", "abc", "", "01"]) {
      expect(parseCaptureLines(raw)).toBeNull();
    }
  });
});

describe("GET /capture-tab", () => {
  test("対象タブの画面内容をプレーンテキストで返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    serve(mgr);

    const res = await request(`/capture-tab?tabId=${tabId}`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, text: "screen-text-0" });
  });

  test("linesを指定するとその範囲をセッションへ渡す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    serve(mgr);

    const byCount = await request(`/capture-tab?tabId=${tabId}&lines=200`, {});
    const all = await request(`/capture-tab?tabId=${tabId}&lines=all`, {});

    expect(await byCount.json()).toEqual({ ok: true, text: "screen-text-0:200" });
    expect(await all.json()).toEqual({ ok: true, text: "screen-text-0:all" });
  });

  test("linesが正の整数でもallでもなければ400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    serve(mgr);

    const res = await request(`/capture-tab?tabId=${tabId}&lines=0`, {});

    expect(res.status).toBe(400);
  });

  test("存在しないtabIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/capture-tab?tabId=not-found");

    expect(res.status).toBe(404);
  });

  test("tabId未指定は400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/capture-tab");

    expect(res.status).toBe(400);
  });
});

describe("POST /split-tile", () => {
  test("対象タイルを分割し、新規tileId/tabIdを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const res = await request("/split-tile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, orientation: "vertical" }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; tileId: string; tabId: string };
    expect(body.ok).toBe(true);
    expect(mgr.snapshot().workspace.board!.layout.kind).toBe("split");
    expect(mgr.hasTab(body.tabId)).toBe(true);
  });

  test("存在しないtileIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/split-tile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId: "not-found", orientation: "vertical" }),
    });

    expect(res.status).toBe(404);
  });

  test("不正なorientationは400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const res = await request("/split-tile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, orientation: "diagonal" }),
    });

    expect(res.status).toBe(400);
  });

  test("cwdを指定すると新規タブのセッションへ渡る", async () => {
    const { mgr, sessionOpts } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const res = await request("/split-tile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, orientation: "vertical", cwd: "/tmp/project" }),
    });
    resolvePending(mgr);

    expect(res.status).toBe(200);
    expect(sessionOpts[1]?.cwd).toBe("/tmp/project");
  });

  test("空文字列のcwdは400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const res = await request("/split-tile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, orientation: "vertical", cwd: "" }),
    });

    expect(res.status).toBe(400);
  });
});

describe("POST /new-tab", () => {
  test("対象タイルに新規タブを作成し、tabIdを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const res = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; tabId: string };
    expect(body.ok).toBe(true);
    expect((mgr.snapshot().workspace.board!.layout as TileLeaf).tabIds).toContain(body.tabId);
  });

  test("存在しないtileIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId: "not-found" }),
    });

    expect(res.status).toBe(404);
  });

  test("urlを指定するとブラウザタブを作成する。hasTabはfalseのまま", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const res = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, url: "https://example.com" }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; tabId: string };
    expect(body.ok).toBe(true);
    expect(mgr.snapshot().workspace.board!.tabs[body.tabId]).toEqual({
      kind: "browser",
      url: "https://example.com",
    });
    expect(mgr.hasTab(body.tabId)).toBe(false);
  });

  test("nameを指定すると作成したタブにその名前を付ける（ターミナル・ブラウザとも）", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const terminal = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, name: "server" }),
    });
    const browser = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, url: "https://example.com", name: "rrmap" }),
    });

    const terminalTabId = ((await terminal.json()) as { tabId: string }).tabId;
    const browserTabId = ((await browser.json()) as { tabId: string }).tabId;
    expect(mgr.listWorkspaces()[0]?.boards[0]?.tabNames).toEqual({
      [terminalTabId]: "server",
      [browserTabId]: "rrmap",
    });
  });

  test("空白だけのnameは400を返し、タブを作らない", async () => {
    const { mgr } = createTestWorkspaceManager();
    const layout = mgr.snapshot().workspace.board!.layout as TileLeaf;
    serve(mgr);

    const res = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId: layout.id, name: "  " }),
    });

    expect(res.status).toBe(400);
    expect((mgr.snapshot().workspace.board!.layout as TileLeaf).tabIds).toEqual(layout.tabIds);
  });

  test("空文字列のurlは400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const res = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, url: "" }),
    });

    expect(res.status).toBe(400);
  });

  test("customView:trueを指定すると設定済みのcustomViewを開くブラウザタブを作成する", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr, () => [
      { id: "notes", name: "Notes", icon: "N", url: "file:///tmp/notes.html", handlerNames: [] },
    ]);

    const res = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, customView: true }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; tabId: string };
    expect(body.ok).toBe(true);
    expect(mgr.snapshot().workspace.board!.tabs[body.tabId]).toEqual({
      kind: "browser",
      url: "file:///tmp/notes.html",
    });
  });

  test("customViewが未設定の状態でcustomView:trueを指定すると400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const res = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, customView: true }),
    });

    expect(res.status).toBe(400);
  });

  test("customViewIdを指定するとそのidのcustomViewを開く", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr, () => [
      { id: "notes", name: "Notes", icon: "N", url: "file:///tmp/notes.html", handlerNames: [] },
      {
        id: "worktrees",
        name: "Worktrees",
        icon: "W",
        url: "file:///tmp/worktrees.html",
        handlerNames: [],
      },
    ]);

    const res = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, customView: true, customViewId: "worktrees" }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; tabId: string };
    expect(mgr.snapshot().workspace.board!.tabs[body.tabId]).toEqual({
      kind: "browser",
      url: "file:///tmp/worktrees.html",
    });
  });

  test("存在しないcustomViewIdを指定すると400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr, () => [
      { id: "notes", name: "Notes", icon: "N", url: "file:///tmp/notes.html", handlerNames: [] },
    ]);

    const res = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, customView: true, customViewId: "missing" }),
    });

    expect(res.status).toBe(400);
  });

  test("customView無しでcustomViewIdだけ指定すると400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr, () => [
      { id: "notes", name: "Notes", icon: "N", url: "file:///tmp/notes.html", handlerNames: [] },
    ]);

    const res = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, customViewId: "notes" }),
    });

    expect(res.status).toBe(400);
  });

  test("urlとcustomViewを同時に指定すると400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr, () => [
      { id: "notes", name: "Notes", icon: "N", url: "file:///tmp/notes.html", handlerNames: [] },
    ]);

    const res = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, url: "https://example.com", customView: true }),
    });

    expect(res.status).toBe(400);
  });

  test("shellProfileIdを指定すると解決されたcommandでターミナルタブを作成する", async () => {
    const { mgr, sessionOpts } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(
      mgr,
      () => [],
      () => {},
      undefined,
      undefined,
      () => [{ id: "wsl-ubuntu", name: "WSL: Ubuntu", command: "wsl.exe -d Ubuntu" }],
    );

    const res = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, shellProfileId: "wsl-ubuntu" }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; tabId: string };
    expect(body.ok).toBe(true);
    expect(mgr.hasTab(body.tabId)).toBe(true);
    resolvePending(mgr);
    expect(sessionOpts[1]?.shell).toBe("wsl.exe -d Ubuntu");
  });

  test("未知のshellProfileIdを指定すると400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const res = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, shellProfileId: "unknown" }),
    });

    expect(res.status).toBe(400);
  });

  test("urlとshellProfileIdを同時に指定すると400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const res = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, url: "https://example.com", shellProfileId: "wsl-ubuntu" }),
    });

    expect(res.status).toBe(400);
  });

  test("cwdを指定するとそのタブのセッションへ渡る", async () => {
    const { mgr, sessionOpts } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const res = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, cwd: "/tmp/project" }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; tabId: string };
    expect(body.ok).toBe(true);
    resolvePending(mgr);
    expect(sessionOpts[1]?.cwd).toBe("/tmp/project");
  });

  test("cwdとshellProfileIdは併用でき、両方がセッションへ渡る", async () => {
    const { mgr, sessionOpts } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(
      mgr,
      () => [],
      () => {},
      undefined,
      undefined,
      () => [{ id: "wsl-ubuntu", name: "WSL: Ubuntu", command: "wsl.exe -d Ubuntu" }],
    );

    const res = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, shellProfileId: "wsl-ubuntu", cwd: "/tmp/project" }),
    });

    expect(res.status).toBe(200);
    resolvePending(mgr);
    expect(sessionOpts[1]?.shell).toBe("wsl.exe -d Ubuntu");
    expect(sessionOpts[1]?.cwd).toBe("/tmp/project");
  });

  test("空文字列のcwdは400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const res = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, cwd: "" }),
    });

    expect(res.status).toBe(400);
  });

  test("cwdとurlを同時に指定すると400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const res = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, url: "https://example.com", cwd: "/tmp/project" }),
    });

    expect(res.status).toBe(400);
  });

  test("cwdとcustomViewを同時に指定すると400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr, () => [
      { id: "notes", name: "Notes", icon: "N", url: "file:///tmp/notes.html", handlerNames: [] },
    ]);

    const res = await request("/new-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, customView: true, cwd: "/tmp/project" }),
    });

    expect(res.status).toBe(400);
  });
});

describe("GET /shell-profiles", () => {
  test("getShellProfiles未指定時は空配列を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/shell-profiles");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; profiles: unknown[] };
    expect(body.ok).toBe(true);
    expect(body.profiles).toEqual([]);
  });

  test("getShellProfilesが返すプロファイル一覧を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const profiles = [{ id: "powershell", name: "PowerShell", command: "powershell.exe -NoLogo" }];
    serve(
      mgr,
      () => [],
      () => {},
      undefined,
      undefined,
      () => profiles,
    );

    const res = await request("/shell-profiles");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; profiles: unknown[] };
    expect(body.profiles).toEqual(profiles);
  });
});

describe("GET /keybindings", () => {
  test("getKeybindingsが返す設定をprefix・エントリ一覧へ均して返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(
      mgr,
      () => [],
      () => {},
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => ({
        prefix: "ctrl+b",
        bindings: {
          d: "split-vertical",
          r: { target: { kind: "custom", id: "handler-0" }, description: "設定をリロードする" },
        },
        repeatTimeoutMs: 500,
      }),
    );

    const res = await request("/keybindings");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      prefix: "ctrl+b",
      repeatTimeoutMs: 500,
      entries: [
        { key: "d", action: "split-vertical", repeat: false, noPrefix: false },
        {
          key: "r",
          action: "function",
          description: "設定をリロードする",
          repeat: false,
          noPrefix: false,
        },
      ],
    });
  });

  test("getKeybindings未指定時はprefix:null・空のエントリ一覧を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/keybindings");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      prefix: null,
      repeatTimeoutMs: 500,
      entries: [],
    });
  });
});

describe("POST /switch-tab", () => {
  test("対象タイル内でアクティブタブを切り替える", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const firstTabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    mgr.newTab(tileId);
    serve(mgr);

    const res = await request("/switch-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, tabId: firstTabId }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect((mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId).toBe(firstTabId);
  });

  test("存在しないtileId/tabIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    serve(mgr);

    const res = await request("/switch-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId: "not-found", tabId }),
    });

    expect(res.status).toBe(404);
  });
});

describe("POST /cycle-tab", () => {
  test("prevで1つ前のタブへ切り替える", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const firstTabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    mgr.newTab(tileId);
    serve(mgr);

    const res = await request("/cycle-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, direction: "prev" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect((mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId).toBe(firstTabId);
  });

  test("タブが1枚だけのタイルは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const res = await request("/cycle-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, direction: "next" }),
    });

    expect(res.status).toBe(404);
  });

  test("未知のdirectionは400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const res = await request("/cycle-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, direction: "up" }),
    });

    expect(res.status).toBe(400);
  });
});

describe("POST /close-tab", () => {
  test("対象タブを閉じる", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const firstTabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    mgr.newTab(tileId);
    serve(mgr);

    const res = await request("/close-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId, tabId: firstTabId }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mgr.hasTab(firstTabId)).toBe(false);
  });

  test("ワークスペース最後の1枚のタイルの最後のタブは閉じられず404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const leaf = mgr.snapshot().workspace.board!.layout as TileLeaf;
    serve(mgr);

    const res = await request("/close-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId: leaf.id, tabId: leaf.activeTabId }),
    });

    expect(res.status).toBe(404);
  });
});

describe("POST /respawn-tab", () => {
  test("対象タブを再起動する", async () => {
    const { mgr } = createTestWorkspaceManager();
    const firstTabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    serve(mgr);

    const res = await request("/respawn-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: firstTabId }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  test("存在しないtabIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/respawn-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: "not-found" }),
    });

    expect(res.status).toBe(404);
  });

  test("未知のshellProfileIdは400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const firstTabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    serve(mgr);

    const res = await request("/respawn-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: firstTabId, shellProfileId: "unknown" }),
    });

    expect(res.status).toBe(400);
  });
});

describe("POST /focus-tile", () => {
  test("対象タイルへフォーカスを移す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const firstTileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    mgr.splitTile(firstTileId, "vertical");
    serve(mgr);

    const res = await request("/focus-tile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId: firstTileId }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mgr.snapshot().workspace.board!.focusedTileId).toBe(firstTileId);
  });

  test("存在しないtileIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/focus-tile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId: "not-found" }),
    });

    expect(res.status).toBe(404);
  });
});

describe("POST /focus-direction", () => {
  test("指定方向の隣接タイルへフォーカスを移す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const firstTileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    mgr.splitTile(firstTileId, "vertical");
    mgr.focusTile(firstTileId);
    serve(mgr);

    const res = await request("/focus-direction", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ direction: "right" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mgr.snapshot().workspace.board!.focusedTileId).not.toBe(firstTileId);
  });

  test("不正なdirectionは400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/focus-direction", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ direction: "diagonal" }),
    });

    expect(res.status).toBe(400);
  });
});

describe("POST /zoom-tile", () => {
  test("1回目でズームON、2回目でOFFに戻る。トグル後の状態を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const on = await request("/zoom-tile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId }),
    });
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({ ok: true, zoomed: true });
    expect(mgr.snapshot().workspace.board!.zoomedTileId).toBe(tileId);

    const off = await request("/zoom-tile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId }),
    });
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ ok: true, zoomed: false });
    expect(mgr.snapshot().workspace.board!.zoomedTileId).toBeNull();
  });

  test("存在しないtileIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/zoom-tile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId: "not-found" }),
    });

    expect(res.status).toBe(404);
  });
});

describe("POST /tab-auto-zoom", () => {
  function post(body: unknown): ReturnType<typeof request> {
    return request("/tab-auto-zoom", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  test("フォーカス中のタブに付けるとズームし、外すと解除する", async () => {
    const { mgr } = createTestWorkspaceManager();
    const leaf = mgr.snapshot().workspace.board!.layout as TileLeaf;
    serve(mgr);

    const on = await post({ tabId: leaf.activeTabId, enabled: true });
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({ ok: true });
    expect(mgr.snapshot().workspace.board!.autoZoomTabIds).toEqual([leaf.activeTabId]);
    expect(mgr.snapshot().workspace.board!.zoomedTileId).toBe(leaf.id);

    const off = await post({ tabId: leaf.activeTabId, enabled: false });
    expect(off.status).toBe(200);
    expect(mgr.snapshot().workspace.board!.zoomedTileId).toBeNull();
  });

  test("ブラウザタブにも付けられる", async () => {
    const { mgr } = createTestWorkspaceManager();
    const leaf = mgr.snapshot().workspace.board!.layout as TileLeaf;
    const browserTabId = mgr.newBrowserTab(leaf.id, "https://example.com") as string;
    serve(mgr);

    const res = await post({ tabId: browserTabId, enabled: true });
    expect(res.status).toBe(200);
    expect(mgr.snapshot().workspace.board!.autoZoomTabIds).toEqual([browserTabId]);
  });

  test("存在しないtabIdは404、enabledが無ければ400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    expect((await post({ tabId: "not-found", enabled: true })).status).toBe(404);
    expect((await post({ tabId: "not-found" })).status).toBe(400);
  });
});

describe("POST /resize-tile", () => {
  test("指定方向へタイルを拡大する（既定量）", async () => {
    const { mgr } = createTestWorkspaceManager();
    const firstTileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    mgr.splitTile(firstTileId, "vertical");
    serve(mgr);

    const res = await request("/resize-tile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId: firstTileId, direction: "right" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const split = mgr.snapshot().workspace.board!.layout as TileSplit;
    expect(split.ratio).toBeCloseTo(0.55, 5);
  });

  test("amountを指定するとその分だけratioが変わる", async () => {
    const { mgr } = createTestWorkspaceManager();
    const firstTileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    mgr.splitTile(firstTileId, "vertical");
    serve(mgr);

    const res = await request("/resize-tile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId: firstTileId, direction: "left", amount: 0.2 }),
    });

    expect(res.status).toBe(200);
    const split = mgr.snapshot().workspace.board!.layout as TileSplit;
    expect(split.ratio).toBeCloseTo(0.3, 5);
  });

  test("該当軸のsplit祖先が無い場合は404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const firstTileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const res = await request("/resize-tile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId: firstTileId, direction: "right" }),
    });

    expect(res.status).toBe(404);
  });

  test("不正なdirectionは400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const firstTileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const res = await request("/resize-tile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId: firstTileId, direction: "diagonal" }),
    });

    expect(res.status).toBe(400);
  });

  test("amountが範囲外(0以下・1超)は400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const firstTileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const zero = await request("/resize-tile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId: firstTileId, direction: "right", amount: 0 }),
    });
    expect(zero.status).toBe(400);

    const tooLarge = await request("/resize-tile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tileId: firstTileId, direction: "right", amount: 1.5 }),
    });
    expect(tooLarge.status).toBe(400);
  });
});

describe("POST /new-workspace, POST /switch-workspace, POST /close-workspace", () => {
  test("new-workspace: 新規ワークスペースを作成しアクティブにして、workspaceIdを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const firstId = mgr.snapshot().activeWorkspaceId;
    serve(mgr);

    const res = await request("/new-workspace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; workspaceId: string };
    expect(body.ok).toBe(true);
    expect(body.workspaceId).not.toBe(firstId);
    expect(mgr.snapshot().activeWorkspaceId).toBe(body.workspaceId);
    expect(mgr.snapshot().workspaceIds).toEqual([firstId, body.workspaceId]);
  });

  test("switch-workspace: 指定したワークスペースへ切り替える", async () => {
    const { mgr } = createTestWorkspaceManager();
    const firstId = mgr.snapshot().activeWorkspaceId;
    mgr.newWorkspace();
    serve(mgr);

    const res = await request("/switch-workspace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspaceId: firstId }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mgr.snapshot().activeWorkspaceId).toBe(firstId);
  });

  test("switch-workspace: 存在しないworkspaceIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/switch-workspace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspaceId: "not-found" }),
    });

    expect(res.status).toBe(404);
  });

  test("close-workspace: 非アクティブなワークスペースを閉じる", async () => {
    const { mgr } = createTestWorkspaceManager();
    const firstId = mgr.snapshot().activeWorkspaceId;
    mgr.newWorkspace();
    const secondId = mgr.snapshot().activeWorkspaceId;
    mgr.switchWorkspace(firstId);
    serve(mgr);

    const res = await request("/close-workspace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspaceId: secondId }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mgr.snapshot().workspaceIds).toEqual([firstId]);
  });

  test("close-workspace: 存在しないworkspaceIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/close-workspace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspaceId: "not-found" }),
    });

    expect(res.status).toBe(404);
  });

  test("close-workspace: 最後の1つのワークスペースは409を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const onlyId = mgr.snapshot().activeWorkspaceId;
    serve(mgr);

    const res = await request("/close-workspace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspaceId: onlyId }),
    });

    expect(res.status).toBe(409);
  });
});

describe("POST /move-workspace", () => {
  function moveWorkspace(workspaceId: string, direction: string): ReturnType<typeof request> {
    return request("/move-workspace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspaceId, direction }),
    });
  }

  test("direction: downで1つ後ろへ移動する", async () => {
    const { mgr } = createTestWorkspaceManager();
    const firstId = mgr.snapshot().activeWorkspaceId;
    mgr.newWorkspace();
    const secondId = mgr.snapshot().activeWorkspaceId;
    serve(mgr);

    const res = await moveWorkspace(firstId, "down");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mgr.snapshot().workspaceIds).toEqual([secondId, firstId]);
  });

  test("direction: upで1つ手前へ移動する", async () => {
    const { mgr } = createTestWorkspaceManager();
    const firstId = mgr.snapshot().activeWorkspaceId;
    mgr.newWorkspace();
    const secondId = mgr.snapshot().activeWorkspaceId;
    serve(mgr);

    const res = await moveWorkspace(secondId, "up");

    expect(res.status).toBe(200);
    expect(mgr.snapshot().workspaceIds).toEqual([secondId, firstId]);
  });

  test("端でこれ以上動かせない場合もokを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const onlyId = mgr.snapshot().activeWorkspaceId;
    serve(mgr);

    const res = await moveWorkspace(onlyId, "up");

    expect(res.status).toBe(200);
    expect(mgr.snapshot().workspaceIds).toEqual([onlyId]);
  });

  test("存在しないworkspaceIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    expect((await moveWorkspace("not-found", "up")).status).toBe(404);
  });

  test("未知のdirectionは400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const onlyId = mgr.snapshot().activeWorkspaceId;
    serve(mgr);

    expect((await moveWorkspace(onlyId, "sideways")).status).toBe(400);
  });
});

describe("POST /move-board", () => {
  function moveBoard(boardId: string, direction: string): ReturnType<typeof request> {
    return request("/move-board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ boardId, direction }),
    });
  }

  function listBoardIds(mgr: WorkspaceManager): string[] {
    return mgr.snapshot().workspace.boardIds;
  }

  test("direction: downで1つ後ろへ移動する", async () => {
    const { mgr } = createTestWorkspaceManager();
    const workspaceId = mgr.snapshot().activeWorkspaceId;
    const firstId = mgr.snapshot().workspace.activeBoardId as string;
    const secondId = mgr.newBoard(workspaceId) as string;
    serve(mgr);

    const res = await moveBoard(firstId, "down");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(listBoardIds(mgr)).toEqual([secondId, firstId]);
  });

  test("direction: upで1つ手前へ移動する", async () => {
    const { mgr } = createTestWorkspaceManager();
    const workspaceId = mgr.snapshot().activeWorkspaceId;
    const firstId = mgr.snapshot().workspace.activeBoardId as string;
    const secondId = mgr.newBoard(workspaceId) as string;
    serve(mgr);

    const res = await moveBoard(secondId, "up");

    expect(res.status).toBe(200);
    expect(listBoardIds(mgr)).toEqual([secondId, firstId]);
  });

  test("端でこれ以上動かせない場合もokを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const onlyId = mgr.snapshot().workspace.activeBoardId as string;
    serve(mgr);

    const res = await moveBoard(onlyId, "up");

    expect(res.status).toBe(200);
    expect(listBoardIds(mgr)).toEqual([onlyId]);
  });

  test("存在しないboardIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    expect((await moveBoard("not-found", "up")).status).toBe(404);
  });

  test("未知のdirectionは400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const onlyId = mgr.snapshot().workspace.activeBoardId as string;
    serve(mgr);

    expect((await moveBoard(onlyId, "sideways")).status).toBe(400);
  });
});

describe("POST /move-board-to-workspace", () => {
  function moveBoardToWorkspace(boardId: string, workspaceId: string): ReturnType<typeof request> {
    return request("/move-board-to-workspace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ boardId, workspaceId }),
    });
  }

  /** ワークスペースAに2つ、ワークスペースBに1つBoardがある状態を作る */
  function createTwoWorkspaces(mgr: WorkspaceManager) {
    const wsA = mgr.snapshot().activeWorkspaceId;
    const boardA1 = mgr.snapshot().workspace.activeBoardId as string;
    const boardA2 = mgr.newBoard(wsA) as string;
    const wsB = mgr.newWorkspace();
    mgr.switchWorkspace(wsA);
    return { wsA, wsB, boardA1, boardA2 };
  }

  function boardIdsOf(mgr: WorkspaceManager, workspaceId: string): string[] | undefined {
    return mgr
      .listWorkspaces()
      .find((e) => e.workspaceId === workspaceId)
      ?.boards.map((b) => b.boardId);
  }

  test("指定したワークスペースの末尾へ移動する", async () => {
    const { mgr } = createTestWorkspaceManager();
    const { wsA, wsB, boardA1, boardA2 } = createTwoWorkspaces(mgr);
    serve(mgr);

    const res = await moveBoardToWorkspace(boardA2, wsB);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(boardIdsOf(mgr, wsA)).toEqual([boardA1]);
    expect(boardIdsOf(mgr, wsB)?.at(-1)).toBe(boardA2);
  });

  test("移動元が空になってもワークスペースは残る", async () => {
    const { mgr } = createTestWorkspaceManager();
    const { wsA, wsB, boardA1, boardA2 } = createTwoWorkspaces(mgr);
    serve(mgr);

    await moveBoardToWorkspace(boardA2, wsB);
    const res = await moveBoardToWorkspace(boardA1, wsB);

    expect(await res.json()).toEqual({ ok: true });
    expect(mgr.snapshot().workspaceIds).toEqual([wsA, wsB]);
    expect(boardIdsOf(mgr, wsA)).toEqual([]);
  });

  test("存在しないboardId・workspaceIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const { wsB, boardA2 } = createTwoWorkspaces(mgr);
    serve(mgr);

    expect((await moveBoardToWorkspace("not-found", wsB)).status).toBe(404);
    expect((await moveBoardToWorkspace(boardA2, "not-found")).status).toBe(404);
  });

  test("workspaceIdが無いbodyは400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const boardId = mgr.snapshot().workspace.activeBoardId as string;
    serve(mgr);

    const res = await request("/move-board-to-workspace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ boardId }),
    });

    expect(res.status).toBe(400);
  });
});

describe("POST /new-board, POST /switch-board, POST /close-board, POST /rename-board", () => {
  test("new-board: workspaceId省略時はアクティブなワークスペースに作成しboardIdを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const workspaceId = mgr.snapshot().activeWorkspaceId;
    const firstBoardId = mgr.listWorkspaces()[0]?.activeBoardId;
    serve(mgr);

    const res = await request("/new-board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; boardId: string };
    expect(body.ok).toBe(true);
    expect(body.boardId).not.toBe(firstBoardId);
    const entry = mgr.listWorkspaces().find((e) => e.workspaceId === workspaceId);
    expect(entry?.activeBoardId).toBe(body.boardId);
  });

  test("new-board: activate=falseならBoardは増えるがアクティブは変わらない", async () => {
    const { mgr } = createTestWorkspaceManager();
    const workspaceId = mgr.snapshot().activeWorkspaceId;
    const firstBoardId = mgr.listWorkspaces()[0]?.activeBoardId;
    serve(mgr);

    const res = await request("/new-board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ activate: false }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; boardId: string };
    expect(body.boardId).not.toBe(firstBoardId);
    const entry = mgr.listWorkspaces().find((e) => e.workspaceId === workspaceId);
    expect(entry?.boards.map((b) => b.boardId)).toContain(body.boardId);
    expect(entry?.activeBoardId).toBe(firstBoardId);
  });

  test("new-board: worktreePathを渡すと/listのBoardに載る", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/new-board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ worktreePath: "/repo/work/feature" }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { boardId: string };
    const listed = await request("/list");
    const listBody = (await listed.json()) as {
      workspaces: { boards: { boardId: string; worktreePath: string | null }[] }[];
    };
    const boards = listBody.workspaces.flatMap((w) => w.boards);
    expect(boards.find((b) => b.boardId === body.boardId)?.worktreePath).toBe("/repo/work/feature");
    expect(boards.filter((b) => b.worktreePath === null)).toHaveLength(1);
  });

  test("new-board: nameを渡すとその名前のBoardができる", async () => {
    const { mgr } = createTestWorkspaceManager();
    const workspaceId = mgr.snapshot().activeWorkspaceId;
    serve(mgr);

    const res = await request("/new-board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "repo-a" }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { boardId: string };
    const entry = mgr.listWorkspaces().find((e) => e.workspaceId === workspaceId);
    expect(entry?.boards.find((b) => b.boardId === body.boardId)?.name).toBe("repo-a");
  });

  test("new-board: nameが空文字列ならデフォルトラベルのままにする", async () => {
    const { mgr } = createTestWorkspaceManager();
    const workspaceId = mgr.snapshot().activeWorkspaceId;
    serve(mgr);

    const res = await request("/new-board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "" }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { boardId: string };
    const entry = mgr.listWorkspaces().find((e) => e.workspaceId === workspaceId);
    expect(entry?.boards.find((b) => b.boardId === body.boardId)?.name).toBeNull();
  });

  test("new-board: nameが文字列以外なら400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/new-board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: 1 }),
    });

    expect(res.status).toBe(400);
  });

  test("new-board: worktreePathが文字列以外なら400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/new-board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ worktreePath: 1 }),
    });

    expect(res.status).toBe(400);
  });

  test("new-board: activateがboolean以外なら400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/new-board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ activate: "yes" }),
    });

    expect(res.status).toBe(400);
  });

  test("new-board: 存在しないworkspaceIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/new-board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspaceId: "not-found" }),
    });

    expect(res.status).toBe(404);
  });

  test("switch-board: 指定したBoardへ切り替える", async () => {
    const { mgr } = createTestWorkspaceManager();
    const workspaceId = mgr.snapshot().activeWorkspaceId;
    const firstBoardId = mgr.listWorkspaces()[0]?.activeBoardId as string;
    mgr.newBoard(workspaceId);
    serve(mgr);

    const res = await request("/switch-board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ boardId: firstBoardId }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const entry = mgr.listWorkspaces().find((e) => e.workspaceId === workspaceId);
    expect(entry?.activeBoardId).toBe(firstBoardId);
  });

  test("switch-board: 存在しないboardIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/switch-board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ boardId: "not-found" }),
    });

    expect(res.status).toBe(404);
  });

  test("close-board: 非アクティブなBoardを閉じる", async () => {
    const { mgr } = createTestWorkspaceManager();
    const workspaceId = mgr.snapshot().activeWorkspaceId;
    const firstBoardId = mgr.listWorkspaces()[0]?.activeBoardId as string;
    mgr.newBoard(workspaceId);
    mgr.switchBoard(firstBoardId);
    const secondBoardId = mgr
      .listWorkspaces()
      .find((e) => e.workspaceId === workspaceId)
      ?.boards.find((b) => b.boardId !== firstBoardId)?.boardId as string;
    serve(mgr);

    const res = await request("/close-board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ boardId: secondBoardId }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const entry = mgr.listWorkspaces().find((e) => e.workspaceId === workspaceId);
    expect(entry?.boards.map((b) => b.boardId)).toEqual([firstBoardId]);
  });

  test("close-board: 存在しないboardIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/close-board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ boardId: "not-found" }),
    });

    expect(res.status).toBe(404);
  });

  test("close-board: ワークスペース内最後の1つのBoardは409を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const onlyBoardId = mgr.listWorkspaces()[0]?.activeBoardId as string;
    serve(mgr);

    const res = await request("/close-board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ boardId: onlyBoardId }),
    });

    expect(res.status).toBe(409);
  });

  test("rename-board: 名前を設定できる", async () => {
    const { mgr } = createTestWorkspaceManager();
    const workspaceId = mgr.snapshot().activeWorkspaceId;
    const boardId = mgr.listWorkspaces()[0]?.activeBoardId as string;
    serve(mgr);

    const res = await request("/rename-board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ boardId, name: "repo-a" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const entry = mgr.listWorkspaces().find((e) => e.workspaceId === workspaceId);
    expect(entry?.boards.find((b) => b.boardId === boardId)?.name).toBe("repo-a");
  });

  test("rename-board: 空文字列を渡すとデフォルトラベルへリセットされる", async () => {
    const { mgr } = createTestWorkspaceManager();
    const workspaceId = mgr.snapshot().activeWorkspaceId;
    const boardId = mgr.listWorkspaces()[0]?.activeBoardId as string;
    mgr.setBoardName(boardId, "repo-a");
    serve(mgr);

    const res = await request("/rename-board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ boardId, name: "" }),
    });

    expect(res.status).toBe(200);
    const entry = mgr.listWorkspaces().find((e) => e.workspaceId === workspaceId);
    expect(entry?.boards.find((b) => b.boardId === boardId)?.name).toBeNull();
  });

  test("rename-board: 存在しないboardIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/rename-board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ boardId: "not-found", name: "x" }),
    });

    expect(res.status).toBe(404);
  });
});

describe("POST /browser-navigate, GET /browser-get-text, GET /browser-get-html", () => {
  test("browser-navigate: 対象がブラウザタブでアクティブなワークスペースならbrowserBridge.navigateを呼びok:trueを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabId = mgr.newBrowserTab(tileId, "https://example.com") as string;
    let received: unknown;
    const bridge = createFakeBrowserBridge({
      navigate: async (t, u) => {
        received = { tabId: t, url: u };
        return { ok: true };
      },
    });
    serve(
      mgr,
      () => [],
      () => {},
      bridge,
    );

    const res = await request("/browser-navigate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId, url: "https://example.org" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(received).toEqual({ tabId, url: "https://example.org" });
  });

  test("browser-navigate: 要求したURLでworkspaceManager側のURLを上書きしない（did-navigateの最終URLを優先する）", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabId = mgr.newBrowserTab(tileId, "https://example.com") as string;
    serve(
      mgr,
      () => [],
      () => {},
      createFakeBrowserBridge({ navigate: async () => ({ ok: true }) }),
    );

    await request("/browser-navigate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId, url: "https://example.org" }),
    });

    expect(mgr.snapshot().workspace.board!.tabs[tabId]).toEqual({
      kind: "browser",
      url: "https://example.com",
    });
  });

  test("browser-navigate: 存在しないtabIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(
      mgr,
      () => [],
      () => {},
      createFakeBrowserBridge(),
    );

    const res = await request("/browser-navigate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: "not-found", url: "https://example.com" }),
    });

    expect(res.status).toBe(404);
  });

  test("browser-navigate: terminalタブを指定すると404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const terminalTabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    serve(
      mgr,
      () => [],
      () => {},
      createFakeBrowserBridge(),
    );

    const res = await request("/browser-navigate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: terminalTabId, url: "https://example.com" }),
    });

    expect(res.status).toBe(404);
  });

  test("browser-navigate: 対象タブの所属ワークスペースが非アクティブなら409を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabId = mgr.newBrowserTab(tileId, "https://example.com") as string;
    mgr.newWorkspace(); // 以後、tabId所属のworkspaceは非アクティブ
    serve(
      mgr,
      () => [],
      () => {},
      createFakeBrowserBridge(),
    );

    const res = await request("/browser-navigate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId, url: "https://example.com" }),
    });

    expect(res.status).toBe(409);
  });

  test("browser-navigate: urlが空/未指定は400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabId = mgr.newBrowserTab(tileId, "https://example.com") as string;
    serve(
      mgr,
      () => [],
      () => {},
      createFakeBrowserBridge(),
    );

    const res = await request("/browser-navigate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId, url: "" }),
    });

    expect(res.status).toBe(400);
  });

  test("browser-navigate: browserBridge.navigateが失敗を返すと409を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabId = mgr.newBrowserTab(tileId, "https://example.com") as string;
    const bridge = createFakeBrowserBridge({
      navigate: async () => ({ ok: false, error: "navigation timed out waiting for page load" }),
    });
    serve(
      mgr,
      () => [],
      () => {},
      bridge,
    );

    const res = await request("/browser-navigate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId, url: "https://example.com" }),
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      ok: false,
      error: "navigation timed out waiting for page load",
    });
  });

  test("browser-reload: hardを付けるとスーパーリロード、省略すると通常の再読み込みをbrowserBridge.reloadへ頼む", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabId = mgr.newBrowserTab(tileId, "https://example.com") as string;
    const received: unknown[] = [];
    const bridge = createFakeBrowserBridge({
      reload: async (t, hard) => {
        received.push({ tabId: t, hard });
        return { ok: true };
      },
    });
    serve(
      mgr,
      () => [],
      () => {},
      bridge,
    );

    for (const body of [{ tabId, hard: true }, { tabId }]) {
      const res = await request("/browser-reload", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    }
    expect(received).toEqual([
      { tabId, hard: true },
      { tabId, hard: false },
    ]);
  });

  test("browser-reload: terminalタブは404、非アクティブなワークスペースのタブは409、hardが真偽値でなければ400", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const terminalTabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    const tabId = mgr.newBrowserTab(tileId, "https://example.com") as string;
    serve(
      mgr,
      () => [],
      () => {},
      createFakeBrowserBridge(),
    );
    const post = (body: unknown) =>
      request("/browser-reload", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    expect((await post({ tabId, hard: "yes" })).status).toBe(400);
    expect((await post({ tabId: terminalTabId })).status).toBe(404);
    mgr.newWorkspace();
    expect((await post({ tabId })).status).toBe(409);
  });

  test("browser-get-text: 対象がブラウザタブでアクティブなワークスペースならテキストを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabId = mgr.newBrowserTab(tileId, "https://example.com") as string;
    const bridge = createFakeBrowserBridge({
      getText: async () => ({ ok: true, text: "Example Domain" }),
    });
    serve(
      mgr,
      () => [],
      () => {},
      bridge,
    );

    const res = await request(`/browser-get-text?tabId=${tabId}`, {});

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, text: "Example Domain" });
  });

  test("browser-get-text: terminalタブは404、tabId未指定は400、非アクティブワークスペースは409", async () => {
    const { mgr } = createTestWorkspaceManager();
    const terminalTabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const browserTabId = mgr.newBrowserTab(tileId, "https://example.com") as string;
    mgr.newWorkspace();
    serve(
      mgr,
      () => [],
      () => {},
      createFakeBrowserBridge(),
    );

    const terminalRes = await request(`/browser-get-text?tabId=${terminalTabId}`, {});
    expect(terminalRes.status).toBe(404);

    const missingRes = await request("/browser-get-text");
    expect(missingRes.status).toBe(400);

    const inactiveRes = await request(`/browser-get-text?tabId=${browserTabId}`, {});
    expect(inactiveRes.status).toBe(409);
  });

  test("browser-get-html: 対象がブラウザタブでアクティブなワークスペースならHTMLを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabId = mgr.newBrowserTab(tileId, "https://example.com") as string;
    const bridge = createFakeBrowserBridge({
      getHtml: async () => ({ ok: true, html: "<html><body>hi</body></html>" }),
    });
    serve(
      mgr,
      () => [],
      () => {},
      bridge,
    );

    const res = await request(`/browser-get-html?tabId=${tabId}`, {});

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, html: "<html><body>hi</body></html>" });
  });

  test("browser-get-html: 存在しないtabIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(
      mgr,
      () => [],
      () => {},
      createFakeBrowserBridge(),
    );

    const res = await request("/browser-get-html?tabId=not-found", {});

    expect(res.status).toBe(404);
  });

  test("browserBridgeを渡さない場合はデフォルトのUNAVAILABLE扱いで409を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabId = mgr.newBrowserTab(tileId, "https://example.com") as string;
    serve(mgr);

    const res = await request(`/browser-get-text?tabId=${tabId}`, {});

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "browser bridge not available" });
  });
});

describe("GET /browser-screenshot", () => {
  test("対象がブラウザタブでアクティブなワークスペースならgetUrl→captureScreenshotの順で呼びPNGを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabId = mgr.newBrowserTab(tileId, "https://example.com") as string;
    const bridge = createFakeBrowserBridge({
      getUrl: async () => ({ ok: true, url: "https://example.com/" }),
    });
    let receivedUrl: unknown;
    const captureScreenshot = createFakeCaptureScreenshot(async (url) => {
      receivedUrl = url;
      return { ok: true, data: new TextEncoder().encode("fake-png-bytes") };
    });
    serve(
      mgr,
      () => [],
      () => {},
      bridge,
      captureScreenshot,
    );

    const res = await request(`/browser-screenshot?tabId=${tabId}`, {});

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(await res.text()).toBe("fake-png-bytes");
    expect(receivedUrl).toBe("https://example.com/");
  });

  test("アプリに撮る手段が無ければ、撮るURLを501で返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabId = mgr.newBrowserTab(tileId, "https://example.com") as string;
    const bridge = createFakeBrowserBridge({
      getUrl: async () => ({ ok: true, url: "https://example.com/now" }),
    });
    serve(
      mgr,
      () => [],
      () => {},
      bridge,
      null,
    );

    const res = await request(`/browser-screenshot?tabId=${tabId}`, {});

    expect(res.status).toBe(501);
    expect(((await res.json()) as { captureUrl?: unknown }).captureUrl).toBe(
      "https://example.com/now",
    );
  });

  test("存在しないtabIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(
      mgr,
      () => [],
      () => {},
      createFakeBrowserBridge(),
      createFakeCaptureScreenshot(),
    );

    const res = await request("/browser-screenshot?tabId=not-found", {});

    expect(res.status).toBe(404);
  });

  test("terminalタブを指定すると404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const terminalTabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    serve(
      mgr,
      () => [],
      () => {},
      createFakeBrowserBridge(),
      createFakeCaptureScreenshot(),
    );

    const res = await request(`/browser-screenshot?tabId=${terminalTabId}`, {});

    expect(res.status).toBe(404);
  });

  test("tabId未指定は400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(
      mgr,
      () => [],
      () => {},
      createFakeBrowserBridge(),
      createFakeCaptureScreenshot(),
    );

    const res = await request("/browser-screenshot");

    expect(res.status).toBe(400);
  });

  test("対象タブの所属ワークスペースが非アクティブなら409を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabId = mgr.newBrowserTab(tileId, "https://example.com") as string;
    mgr.newWorkspace();
    serve(
      mgr,
      () => [],
      () => {},
      createFakeBrowserBridge(),
      createFakeCaptureScreenshot(),
    );

    const res = await request(`/browser-screenshot?tabId=${tabId}`, {});

    expect(res.status).toBe(409);
  });

  test("browserBridge.getUrlが失敗を返すと409を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabId = mgr.newBrowserTab(tileId, "https://example.com") as string;
    const bridge = createFakeBrowserBridge({
      getUrl: async () => ({ ok: false, error: "page not loaded yet" }),
    });
    serve(
      mgr,
      () => [],
      () => {},
      bridge,
      createFakeCaptureScreenshot(),
    );

    const res = await request(`/browser-screenshot?tabId=${tabId}`, {});

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "page not loaded yet" });
  });

  test("captureScreenshotが失敗を返すと409を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabId = mgr.newBrowserTab(tileId, "https://example.com") as string;
    const captureScreenshot = createFakeCaptureScreenshot(async () => ({
      ok: false,
      error: "navigation timed out",
    }));
    serve(
      mgr,
      () => [],
      () => {},
      createFakeBrowserBridge(),
      captureScreenshot,
    );

    const res = await request(`/browser-screenshot?tabId=${tabId}`, {});

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "navigation timed out" });
  });

  test("browserBridgeを渡さない場合はデフォルトのUNAVAILABLE扱いで409を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabId = mgr.newBrowserTab(tileId, "https://example.com") as string;
    serve(mgr);

    const res = await request(`/browser-screenshot?tabId=${tabId}`, {});

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "browser bridge not available" });
  });
});

describe("POST /notify", () => {
  test("titleを渡すとsendNotificationへそのまま渡り、ok:trueを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const notified: unknown[] = [];
    serve(
      mgr,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      (opts) => void notified.push(opts),
    );

    const res = await request("/notify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "ビルド完了", body: "npm run build", silent: true }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(notified).toEqual([{ title: "ビルド完了", body: "npm run build", silent: true }]);
  });

  test("tabIdを渡すとクリック時の遷移先としてsendNotificationへ渡る", async () => {
    const { mgr } = createTestWorkspaceManager();
    const notified: unknown[] = [];
    serve(
      mgr,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      (opts) => void notified.push(opts),
    );

    const res = await request("/notify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "完了", tabId: "tab-1" }),
    });

    expect(res.status).toBe(200);
    expect(notified).toEqual([{ title: "完了", tabId: "tab-1" }]);
  });

  test("tabIdが文字列でなければ400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/notify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "完了", tabId: 1 }),
    });

    expect(res.status).toBe(400);
  });

  test("title未指定は400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/notify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "本文だけ" }),
    });

    expect(res.status).toBe(400);
  });
});

describe("POST /sidebar-view", () => {
  const views = [
    { id: "notes", name: "Notes", icon: "N", url: "file:///tmp/notes.html", handlerNames: [] },
  ];

  /** setSidebarViewはserveの最後の引数なので、間の既定値はundefinedで埋める */
  function createServerWith(requested: string[]) {
    const { mgr } = createTestWorkspaceManager();
    return serve(
      mgr,
      () => views,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      (viewId) => void requested.push(viewId),
    );
  }

  test("customViewのidを指定すると、そのビューへの切替がwebviewへ渡る", async () => {
    const requested: string[] = [];
    createServerWith(requested);

    const res = await request("/sidebar-view", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ viewId: "notes" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, viewId: "notes" });
    expect(requested).toEqual(["notes"]);
  });

  test("ワークスペース一覧のidも指定できる", async () => {
    const requested: string[] = [];
    createServerWith(requested);

    const res = await request("/sidebar-view", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ viewId: "workspaces" }),
    });

    expect(res.status).toBe(200);
    expect(requested).toEqual(["workspaces"]);
  });

  test("未知のidは404を返し、切替を送らない", async () => {
    const requested: string[] = [];
    createServerWith(requested);

    const res = await request("/sidebar-view", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ viewId: "missing" }),
    });

    expect(res.status).toBe(404);
    expect(requested).toEqual([]);
  });

  test("viewId未指定は400を返す", async () => {
    const requested: string[] = [];
    createServerWith(requested);

    const res = await request("/sidebar-view", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(400);
  });
});

describe("POST /show-tab", () => {
  test("非アクティブなワークスペースのタブでも、切替・フォーカス・アクティブ化・ウィンドウ前面化を行いok:trueを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const firstId = mgr.snapshot().activeWorkspaceId;
    const firstTileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const firstTabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    mgr.newTab(firstTileId);
    mgr.newWorkspace(); // 以後firstIdは非アクティブ
    let activated = false;
    serve(
      mgr,
      () => [],
      () => {
        activated = true;
      },
    );

    const res = await request("/show-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: firstTabId }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, workspaceId: firstId, tileId: firstTileId });
    expect(mgr.snapshot().activeWorkspaceId).toBe(firstId);
    expect((mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId).toBe(firstTabId);
    expect(mgr.snapshot().workspace.board!.focusedTileId).toBe(firstTileId);
    expect(activated).toBe(true);
  });

  test("存在しないtabIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/show-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: "not-found" }),
    });

    expect(res.status).toBe(404);
  });

  test("tabId未指定は400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/show-tab", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(400);
  });
});

describe("POST /set-var, GET /get-var, GET /list-vars", () => {
  test("set-varで書いた値をget-var/list-varsで読める", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    serve(mgr);

    const setRes = await request("/set-var", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId, key: "status", value: "running" }),
    });
    expect(setRes.status).toBe(200);
    expect(await setRes.json()).toEqual({ ok: true });

    const getRes = await request(`/get-var?tabId=${tabId}&key=status`, {});
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toEqual({ ok: true, value: "running" });

    const listRes = await request(`/list-vars?tabId=${tabId}`, {});
    expect(listRes.status).toBe(200);
    expect(await listRes.json()).toEqual({ ok: true, vars: { status: "running" } });
  });

  test("別タイル(tileB)からtabAの変数を読める（tabBに書いても混ざらない）", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileA = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabA = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    const splitResult = mgr.splitTile(tileA, "vertical");
    const tabB = splitResult?.tabId as string;
    serve(mgr);

    await request("/set-var", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: tabA, key: "status", value: "from-a" }),
    });

    // tabB視点からtabAのtabIdを指定して読む（別タブからの参照を模す）
    const getFromB = await request(`/get-var?tabId=${tabA}&key=status`, {});
    expect(await getFromB.json()).toEqual({ ok: true, value: "from-a" });

    // tabB自身にはまだ設定されていない
    const getB = await request(`/get-var?tabId=${tabB}&key=status`, {});
    expect(getB.status).toBe(404);
  });

  test("同一タイル内の別タブ(tabB)で変数が混ざらない", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabA = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    const tabB = mgr.newTab(tileId) as string;
    serve(mgr);

    await request("/set-var", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: tabA, key: "agent_status", value: "working" }),
    });
    await request("/set-var", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: tabB, key: "agent_status", value: "idle" }),
    });

    const getA = await request(`/get-var?tabId=${tabA}&key=agent_status`, {});
    expect(await getA.json()).toEqual({ ok: true, value: "working" });

    const getB = await request(`/get-var?tabId=${tabB}&key=agent_status`, {});
    expect(await getB.json()).toEqual({ ok: true, value: "idle" });
  });

  test("set-var: 不正なkey（空白を含む）は400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    serve(mgr);

    const res = await request("/set-var", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId, key: "bad key", value: "v" }),
    });

    expect(res.status).toBe(400);
  });

  test("set-var: 存在しないtabIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/set-var", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: "not-found", key: "k", value: "v" }),
    });

    expect(res.status).toBe(404);
  });

  test("get-var: tabId/keyクエリ未指定は400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/get-var");
    expect(res.status).toBe(400);
  });

  test("get-var: 存在するtabIdだが未設定のkeyは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    serve(mgr);

    const res = await request(`/get-var?tabId=${tabId}&key=not-set`, {});
    expect(res.status).toBe(404);
  });

  test("list-vars: tabId未指定は400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/list-vars");
    expect(res.status).toBe(400);
  });

  test("list-vars: 存在しないtabIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/list-vars?tabId=not-found", {});
    expect(res.status).toBe(404);
  });

  test("list-vars: 何も設定していないtabIdは空オブジェクトを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tabId = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    serve(mgr);

    const res = await request(`/list-vars?tabId=${tabId}`, {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, vars: {} });
  });

  test("find-vars: scopeTabIdの所属Board内のみ検索し、同じワークスペースの別Boardは含まない", async () => {
    const { mgr } = createTestWorkspaceManager();
    const workspaceId = mgr.listWorkspaces()[0]?.workspaceId as string;
    const tabA = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    // 同じワークスペースへ2枚目のBoardを作る（同じレイアウトプリセットを2回適用した状況）
    mgr.newBoard(workspaceId);
    const tileB = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabB = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    const tabB2 = mgr.splitTile(tileB, "vertical")?.tabId as string;
    serve(mgr);

    await request("/set-var", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: tabA, key: "role", value: "claude" }),
    });
    await request("/set-var", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: tabB2, key: "role", value: "claude" }),
    });

    // tabB（2枚目のBoard）を起点にすると、1枚目のBoardのtabAは見つからない
    const res = await request(`/find-vars?key=role&value=claude&scopeTabId=${tabB}`, {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, tabIds: [tabB2] });
  });

  test("find-vars: boardIdを明示するとscopeTabIdの所属Boardより優先される", async () => {
    const { mgr } = createTestWorkspaceManager();
    const workspaceId = mgr.listWorkspaces()[0]?.workspaceId as string;
    const boardA = mgr.listWorkspaces()[0]?.activeBoardId as string;
    const tabA = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    mgr.newBoard(workspaceId);
    const tabB = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    serve(mgr);

    await request("/set-var", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: tabA, key: "role", value: "claude" }),
    });
    await request("/set-var", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: tabB, key: "role", value: "claude" }),
    });

    const res = await request(
      `/find-vars?key=role&value=claude&boardId=${boardA}&scopeTabId=${tabB}`,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, tabIds: [tabA] });
  });

  test("find-vars: boardId・scopeTabId未指定はアクティブBoardを検索する", async () => {
    const { mgr } = createTestWorkspaceManager();
    const workspaceId = mgr.listWorkspaces()[0]?.workspaceId as string;
    const tabA = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    // newBoardで2枚目がアクティブになる
    mgr.newBoard(workspaceId);
    const tabB = (mgr.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    serve(mgr);

    await request("/set-var", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: tabA, key: "role", value: "claude" }),
    });
    await request("/set-var", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: tabB, key: "role", value: "claude" }),
    });

    const res = await request("/find-vars?key=role&value=claude", {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, tabIds: [tabB] });
  });

  test("find-vars: 存在しないscopeTabIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/find-vars?key=role&value=claude&scopeTabId=not-found", {});
    expect(res.status).toBe(404);
  });

  test("find-vars: 存在しないboardIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/find-vars?key=role&value=claude&boardId=not-found", {});
    expect(res.status).toBe(404);
  });

  test("find-vars: key/value未指定は400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/find-vars?key=role");
    expect(res.status).toBe(400);
  });
});

describe("GET /layouts, POST /apply-layout", () => {
  /** ビルトインは設定に同名が無い限り必ず一覧の末尾へ付く（layout-presets.tsのlistResolvedLayouts） */
  const BUILTIN_EMPTY = {
    name: "empty",
    description: BUILTIN_LAYOUT_DESCRIPTIONS.empty,
    projectRoot: null,
    builtin: true,
  };

  const LAYOUTS: LayoutsConfig = {
    dev: {
      description: "Editor + terminal",
      layout: { kind: "tile", tabs: [{ name: "editor", command: "nvim" }] },
    },
    broken: {
      layout: {
        kind: "split",
        orientation: "vertical",
        first: { kind: "tile", tabs: [{ focus: true }] },
        second: { kind: "tile", tabs: [{ focus: true }] },
      },
    },
  };

  function createServerWithLayouts(layouts: LayoutsConfig) {
    const { mgr, sessionOpts } = createTestWorkspaceManager();
    serve(
      mgr,
      () => [],
      () => {},
      undefined,
      undefined,
      () => [],
      () => layouts,
    );
    return { mgr, sessionOpts };
  }

  test("GET /layouts: getLayouts未指定時はビルトインだけを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/layouts");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, layouts: [BUILTIN_EMPTY] });
  });

  // 解決元(projectRoot)を必ず載せる。プロジェクトローカルのプリセットと同名になりうるため、
  // CLI側はこれを見てどちらが適用されるかを表示する
  test("GET /layouts: 設定済みプリセットをname/description/projectRootの一覧として返す", async () => {
    createServerWithLayouts(LAYOUTS);

    const res = await request("/layouts");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; layouts: unknown[] };
    expect(body.layouts).toEqual([
      { name: "broken", projectRoot: null },
      { name: "dev", description: "Editor + terminal", projectRoot: null },
      BUILTIN_EMPTY,
    ]);
  });

  test("POST /apply-layout: 新規Boardとして適用し、boardIdを返す", async () => {
    const { mgr } = createServerWithLayouts(LAYOUTS);
    const firstBoardId = mgr.snapshot().workspace.activeBoardId as string;
    const workspaceCountBefore = mgr.snapshot().workspaceIds.length;

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "dev" }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; boardId: string };
    expect(body.ok).toBe(true);
    expect(body.boardId).not.toBe(firstBoardId);
    // new-boardはアクティブworkspace配下に作るだけで、新規workspaceは作らない
    expect(mgr.snapshot().workspaceIds.length).toBe(workspaceCountBefore);
    expect(mgr.snapshot().workspace.activeBoardId).toBe(body.boardId);
  });

  test("POST /apply-layout: workspaceIdを指定すると、そのworkspace配下に新規Boardを作る", async () => {
    const { mgr } = createServerWithLayouts(LAYOUTS);
    const otherWorkspaceId = mgr.newWorkspace();
    mgr.switchWorkspace(mgr.snapshot().workspaceIds[0] as string);
    const activeWorkspaceId = mgr.snapshot().activeWorkspaceId;

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "dev", workspaceId: otherWorkspaceId }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; boardId: string };
    expect(body.ok).toBe(true);
    // アクティブworkspaceは変わらない（指定先のworkspaceにBoardが追加されるだけ）
    expect(mgr.snapshot().activeWorkspaceId).toBe(activeWorkspaceId);
    const entry = mgr.listWorkspaces().find((w) => w.workspaceId === otherWorkspaceId);
    expect(entry?.boards.some((b) => b.boardId === body.boardId)).toBe(true);
  });

  test("POST /apply-layout: ビルトインのemptyは設定にプリセットが無くても適用できる", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);
    const boardId = mgr.snapshot().workspace.activeBoardId as string;
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    mgr.splitTile(tileId, "vertical");
    resolvePending(mgr);

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "empty", target: "replace", boardId }),
    });

    expect(res.status).toBe(200);
    const board = mgr.findBoard(boardId);
    expect(board?.layout.kind).toBe("leaf");
    expect(listLeaves(board?.layout as TileLeaf)[0]?.tabIds.length).toBe(1);
  });

  test("POST /apply-layout: 存在しないworkspaceIdは404を返す", async () => {
    createServerWithLayouts(LAYOUTS);

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "dev", workspaceId: "not-found" }),
    });

    expect(res.status).toBe(404);
  });

  test("POST /apply-layout: cwdを指定すると、cwd未指定のタブへ既定値として渡る", async () => {
    const { mgr, sessionOpts } = createServerWithLayouts(LAYOUTS);

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "dev", cwd: "/invocation/dir" }),
    });
    resolvePending(mgr);

    expect(res.status).toBe(200);
    expect(sessionOpts.some((o) => o.cwd === "/invocation/dir")).toBe(true);
  });

  test("POST /apply-layout: tabCwdはcwdより優先してタブへ渡る", async () => {
    const { mgr, sessionOpts } = createServerWithLayouts(LAYOUTS);

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "dev", cwd: "/repo/main", tabCwd: "/repo/work/feature" }),
    });
    resolvePending(mgr);

    expect(res.status).toBe(200);
    expect(sessionOpts.some((o) => o.cwd === "/repo/work/feature")).toBe(true);
    expect(sessionOpts.some((o) => o.cwd === "/repo/main")).toBe(false);
  });

  test("POST /apply-layout: tabCwdが空文字列なら400を返す", async () => {
    createServerWithLayouts(LAYOUTS);

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "dev", tabCwd: "" }),
    });

    expect(res.status).toBe(400);
  });

  test("POST /apply-layout: target:replaceは現在アクティブなBoardを置き換える", async () => {
    const { mgr } = createServerWithLayouts(LAYOUTS);
    const activeBoardId = mgr.snapshot().workspace.activeBoardId as string;
    const workspaceCountBefore = mgr.snapshot().workspaceIds.length;

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "dev", target: "replace" }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; boardId: string };
    expect(body.boardId).toBe(activeBoardId);
    expect(mgr.snapshot().workspaceIds.length).toBe(workspaceCountBefore);
  });

  test("POST /apply-layout: target:replaceでboardIdを指定すると、そのBoardを置き換える", async () => {
    const { mgr } = createServerWithLayouts(LAYOUTS);
    const workspaceId = mgr.snapshot().activeWorkspaceId;
    const otherBoardId = mgr.newBoard(workspaceId) as string;
    // アクティブBoardをotherBoardId以外へ戻しておく（指定なしなら誤って選ばれるはず）
    mgr.switchBoard(mgr.snapshot().workspace.boardIds[0] as string);

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "dev", target: "replace", boardId: otherBoardId }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; boardId: string };
    expect(body.boardId).toBe(otherBoardId);
  });

  test("POST /apply-layout: target:replaceで存在しないboardIdは404を返す", async () => {
    createServerWithLayouts(LAYOUTS);

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "dev", target: "replace", boardId: "not-found" }),
    });

    expect(res.status).toBe(404);
  });

  test("POST /apply-layout: 存在しないnameは404を返す", async () => {
    createServerWithLayouts(LAYOUTS);

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "not-found" }),
    });

    expect(res.status).toBe(404);
  });

  test("POST /apply-layout: nameが不正なボディは400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(400);
  });

  test("POST /apply-layout: 検証に失敗するプリセット（focus重複）は400を返し、Boardを作らない", async () => {
    const { mgr } = createServerWithLayouts(LAYOUTS);
    const boardsBefore = mgr.listWorkspaces().flatMap((w) => w.boards.map((b) => b.boardId));
    const activeBefore = mgr.snapshot().workspace.activeBoardId;

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "broken" }),
    });

    expect(res.status).toBe(400);
    expect(mgr.listWorkspaces().flatMap((w) => w.boards.map((b) => b.boardId))).toEqual(
      boardsBefore,
    );
    expect(mgr.snapshot().workspace.activeBoardId).toBe(activeBefore);
  });

  test("POST /apply-layout: 適用したプリセット名をBoardに記録する（既定はrestoreMode: restore）", async () => {
    const { mgr } = createServerWithLayouts(LAYOUTS);

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "dev" }),
    });

    const body = (await res.json()) as { boardId: string };
    expect(mgr.getBoardStartup(body.boardId)).toEqual({ preset: "dev", restoreMode: "restore" });
    expect(mgr.listStartupLayoutBoards()).toEqual([]);
  });

  test("POST /apply-layout: startup:trueなら起動時レイアウトの対象になる", async () => {
    const { mgr } = createServerWithLayouts(LAYOUTS);

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "dev", startup: true }),
    });

    const body = (await res.json()) as { boardId: string };
    expect(mgr.getBoardStartup(body.boardId)).toEqual({ preset: "dev", restoreMode: "layout" });
    expect(mgr.listStartupLayoutBoards()).toEqual([
      { boardId: body.boardId, preset: "dev", resumeOverride: null, resumeCommands: {} },
    ]);
  });

  test("POST /apply-layout: tabCwdは起動時レイアウトの紐づけにも記録される", async () => {
    const { mgr } = createServerWithLayouts(LAYOUTS);

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "dev",
        cwd: "/repo/main",
        tabCwd: "/repo/work/feature",
        startup: true,
      }),
    });

    const body = (await res.json()) as { boardId: string };
    expect(mgr.getBoardStartup(body.boardId)).toEqual({
      preset: "dev",
      restoreMode: "layout",
      cwd: "/repo/main",
      tabCwd: "/repo/work/feature",
    });
    expect(mgr.listStartupLayoutBoards()).toEqual([
      {
        boardId: body.boardId,
        preset: "dev",
        cwd: "/repo/main",
        tabCwd: "/repo/work/feature",
        resumeOverride: null,
        resumeCommands: {},
      },
    ]);
  });

  test("POST /apply-layout: startupがboolean以外のボディは400を返す", async () => {
    createServerWithLayouts(LAYOUTS);

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "dev", startup: "yes" }),
    });

    expect(res.status).toBe(400);
  });

  test("POST /board-phase: mode:setでフェーズを設定し、boardId省略時はアクティブBoardが対象", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);
    const boardId = mgr.snapshot().workspace.activeBoardId as string;

    const res = await request("/board-phase", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "set", phase: "review" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, boardId, phase: "review" });
    expect(mgr.getBoardPhase(boardId)).toBe("review");
  });

  test("POST /board-phase: mode:clearでフェーズを解除する", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);
    const boardId = mgr.snapshot().workspace.activeBoardId as string;
    mgr.setBoardPhase(boardId, "review");

    const res = await request("/board-phase", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "clear", boardId }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, boardId, phase: null });
    expect(mgr.getBoardPhase(boardId)).toBeNull();
  });

  test("POST /board-phase: mode:showは値を変えずに現在値を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);
    const boardId = mgr.snapshot().workspace.activeBoardId as string;
    mgr.setBoardPhase(boardId, "implement");

    const res = await request("/board-phase", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "show", boardId }),
    });

    expect(await res.json()).toEqual({ ok: true, boardId, phase: "implement" });
    expect(mgr.getBoardPhase(boardId)).toBe("implement");
  });

  test("POST /board-phase: mode:setでphase省略・空白のみは400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const omitted = await request("/board-phase", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "set" }),
    });
    expect(omitted.status).toBe(400);

    const blank = await request("/board-phase", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "set", phase: "   " }),
    });
    expect(blank.status).toBe(400);
  });

  test("POST /board-resume: set・show・clearで切り替えを操作し、boardId省略時はアクティブBoardが対象", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);
    const boardId = mgr.snapshot().workspace.activeBoardId as string;
    const post = (body: unknown) =>
      request("/board-resume", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const set = await post({ mode: "set", resume: false });
    expect(await set.json()).toEqual({ ok: true, boardId, resume: false });
    expect(mgr.getBoardResume(boardId)).toBe(false);

    const show = await post({ mode: "show", boardId });
    expect(await show.json()).toEqual({ ok: true, boardId, resume: false });

    const clear = await post({ mode: "clear" });
    expect(await clear.json()).toEqual({ ok: true, boardId, resume: null });
    expect(mgr.getBoardResume(boardId)).toBeNull();
  });

  test("POST /board-resume: mode:setでresumeが真偽値でなければ400、存在しないboardIdは404", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);
    const post = (body: unknown) =>
      request("/board-resume", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    expect((await post({ mode: "set" })).status).toBe(400);
    expect((await post({ mode: "set", resume: "on" })).status).toBe(400);
    expect((await post({ mode: "show", boardId: "board-nope" })).status).toBe(404);
  });

  test("POST /board-phase: 存在しないboardIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/board-phase", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "show", boardId: "board-nope" }),
    });

    expect(res.status).toBe(404);
  });

  test("POST /board-worktree: mode:setで紐づけを設定し、boardId省略時はアクティブBoardが対象", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);
    const boardId = mgr.snapshot().workspace.activeBoardId as string;

    const res = await request("/board-worktree", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "set", path: "/repo/work/feature" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      boardId,
      worktreePath: "/repo/work/feature",
      missing: false,
    });
    expect(mgr.getBoardWorktreePath(boardId)).toBe("/repo/work/feature");
  });

  test("POST /board-worktree: mode:clearで紐づけを解除する", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);
    const boardId = mgr.snapshot().workspace.activeBoardId as string;
    mgr.setBoardWorktreePath(boardId, "/repo/work/feature");

    const res = await request("/board-worktree", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "clear", boardId }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, boardId, worktreePath: null, missing: false });
    expect(mgr.getBoardWorktreePath(boardId)).toBeNull();
  });

  test("POST /board-worktree: mode:showは紐づけを変えずに現在値を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);
    const boardId = mgr.snapshot().workspace.activeBoardId as string;
    mgr.setBoardWorktreePath(boardId, "/repo/work/feature");

    const res = await request("/board-worktree", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "show", boardId }),
    });

    expect(await res.json()).toEqual({
      ok: true,
      boardId,
      worktreePath: "/repo/work/feature",
      missing: false,
    });
    expect(mgr.getBoardWorktreePath(boardId)).toBe("/repo/work/feature");
  });

  test("POST /board-worktree: mode:setでpath省略は400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/board-worktree", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "set" }),
    });

    expect(res.status).toBe(400);
  });

  test("POST /board-worktree: 存在しないboardIdは404を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/board-worktree", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "show", boardId: "board-nope" }),
    });

    expect(res.status).toBe(404);
  });

  test("POST /board-startup: presetを指定してmode:layoutに切り替えられる", async () => {
    const { mgr } = createServerWithLayouts(LAYOUTS);
    const boardId = mgr.snapshot().workspace.activeBoardId as string;

    const res = await request("/board-startup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "layout", preset: "dev" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      boardId,
      startup: { preset: "dev", restoreMode: "layout" },
    });
    expect(mgr.listStartupLayoutBoards()).toEqual([
      { boardId, preset: "dev", resumeOverride: null, resumeCommands: {} },
    ]);
  });

  test("POST /board-startup: preset省略時は既に紐づいているプリセットを引き継ぐ", async () => {
    const { mgr } = createServerWithLayouts(LAYOUTS);
    const boardId = mgr.snapshot().workspace.activeBoardId as string;
    mgr.setBoardStartup(boardId, { preset: "dev", restoreMode: "restore" });

    const res = await request("/board-startup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "layout", boardId }),
    });

    expect(res.status).toBe(200);
    expect(mgr.getBoardStartup(boardId)).toEqual({ preset: "dev", restoreMode: "layout" });
  });

  test("POST /board-startup: mode:clearで紐づけを解除する", async () => {
    const { mgr } = createServerWithLayouts(LAYOUTS);
    const boardId = mgr.snapshot().workspace.activeBoardId as string;
    mgr.setBoardStartup(boardId, { preset: "dev", restoreMode: "layout" });

    const res = await request("/board-startup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "clear", boardId }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, boardId, startup: null });
    expect(mgr.getBoardStartup(boardId)).toBeNull();
  });

  test("POST /board-startup: プリセット未紐づけでpreset省略は400を返す", async () => {
    createServerWithLayouts(LAYOUTS);

    const res = await request("/board-startup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "layout" }),
    });

    expect(res.status).toBe(400);
  });

  test("POST /board-startup: 設定に存在しないpresetは404を返す", async () => {
    createServerWithLayouts(LAYOUTS);

    const res = await request("/board-startup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "layout", preset: "not-found" }),
    });

    expect(res.status).toBe(404);
  });

  test("POST /board-startup: 存在しないboardIdは404、不正なmodeは400を返す", async () => {
    createServerWithLayouts(LAYOUTS);

    const notFound = await request("/board-startup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "clear", boardId: "board-nope" }),
    });
    expect(notFound.status).toBe(404);

    const badMode = await request("/board-startup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "preset" }),
    });
    expect(badMode.status).toBe(400);
  });

  // --- プロジェクトローカルのプリセット ---

  /** 同名の"dev"プリセットを持つプロジェクトを用意し、そのルートを返す */
  function createProjectWithDevPreset(): string {
    projects.set("/proj", {
      dev: { description: "project dev", layout: { kind: "tile", tabs: [{ name: "proj" }] } },
    });
    return "/proj";
  }

  test("GET /layouts: cwdを渡すとプロジェクトローカルのプリセットが同名グローバルより優先される", async () => {
    const projectRoot = createProjectWithDevPreset();
    createServerWithLayouts(LAYOUTS);

    const res = await request(`/layouts?cwd=${encodeURIComponent(projectRoot)}`, {});
    const body = (await res.json()) as {
      layouts: { name: string; description?: string; projectRoot: string | null }[];
    };
    expect(body.layouts).toEqual([
      { name: "dev", description: "project dev", projectRoot },
      { name: "broken", projectRoot: null },
      BUILTIN_EMPTY,
    ]);
  });

  test("POST /apply-layout: cwdから解決したプロジェクトローカルのプリセットを適用し、projectRootを返す", async () => {
    const projectRoot = createProjectWithDevPreset();
    const { mgr } = createServerWithLayouts(LAYOUTS);

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "dev", cwd: projectRoot }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; boardId: string; projectRoot?: string };
    expect(body.ok).toBe(true);
    expect(body.projectRoot).toBe(projectRoot);
    // 適用しただけ（startup未指定）ならrestoreのまま。解決元は覚えておく
    expect(mgr.getBoardStartup(body.boardId)).toEqual({
      preset: "dev",
      restoreMode: "restore",
      projectRoot,
    });
  });

  test("POST /apply-layout: プロジェクトローカル×startupはtrust無しだとneedsTrustを返し、Boardに触れない", async () => {
    const projectRoot = createProjectWithDevPreset();
    const { mgr } = createServerWithLayouts(LAYOUTS);
    const boardsBefore = mgr.listWorkspaces().flatMap((w) => w.boards).length;

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "dev", cwd: projectRoot, startup: true }),
    });

    const body = (await res.json()) as {
      ok: boolean;
      needsTrust?: { projectRoot: string; preset: string };
    };
    expect(body.ok).toBe(false);
    expect(body.needsTrust).toEqual({ projectRoot, preset: "dev" });
    expect(mgr.listWorkspaces().flatMap((w) => w.boards).length).toBe(boardsBefore);
  });

  test("POST /apply-layout: trust:trueなら適用し、解決元込みで起動時レイアウトに紐づける", async () => {
    const projectRoot = createProjectWithDevPreset();
    const { mgr } = createServerWithLayouts(LAYOUTS);

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "dev", cwd: projectRoot, startup: true, trust: true }),
    });

    const body = (await res.json()) as { ok: boolean; boardId: string };
    expect(body.ok).toBe(true);
    expect(mgr.getBoardStartup(body.boardId)).toEqual({
      preset: "dev",
      restoreMode: "layout",
      projectRoot,
    });
    expect(mgr.listStartupLayoutBoards()).toEqual([
      {
        boardId: body.boardId,
        preset: "dev",
        projectRoot,
        resumeOverride: null,
        resumeCommands: {},
      },
    ]);
  });

  test("POST /apply-layout: グローバル由来のプリセットならstartupでもtrustは要らない", async () => {
    const { mgr } = createServerWithLayouts(LAYOUTS);

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "dev", startup: true }),
    });

    const body = (await res.json()) as { ok: boolean; boardId: string };
    expect(body.ok).toBe(true);
    expect(mgr.getBoardStartup(body.boardId)).toEqual({ preset: "dev", restoreMode: "layout" });
  });

  test("POST /apply-layout: グローバル由来×startupは実行ディレクトリも記録する（起動時のcwdの基準になる）", async () => {
    const cwd = "/work/cwd";
    const { mgr } = createServerWithLayouts(LAYOUTS);

    const res = await request("/apply-layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "dev", cwd, startup: true }),
    });

    const body = (await res.json()) as { ok: boolean; boardId: string };
    expect(body.ok).toBe(true);
    expect(mgr.getBoardStartup(body.boardId)).toEqual({
      preset: "dev",
      restoreMode: "layout",
      cwd,
    });
    expect(mgr.listStartupLayoutBoards()).toEqual([
      { boardId: body.boardId, preset: "dev", cwd, resumeOverride: null, resumeCommands: {} },
    ]);
  });

  test("POST /board-startup: プロジェクトローカルのpresetはtrust無しだとneedsTrustを返す", async () => {
    const projectRoot = createProjectWithDevPreset();
    const { mgr } = createServerWithLayouts(LAYOUTS);
    const boardId = mgr.snapshot().workspace.activeBoardId as string;

    const withoutTrust = await request("/board-startup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "layout", boardId, preset: "dev", cwd: projectRoot }),
    });
    const body = (await withoutTrust.json()) as {
      ok: boolean;
      needsTrust?: { projectRoot: string; preset: string };
    };
    expect(body.ok).toBe(false);
    expect(body.needsTrust).toEqual({ projectRoot, preset: "dev" });
    expect(mgr.getBoardStartup(boardId)).toBeNull();

    const withTrust = await request("/board-startup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        mode: "layout",
        boardId,
        preset: "dev",
        cwd: projectRoot,
        trust: true,
      }),
    });
    expect(withTrust.status).toBe(200);
    expect(mgr.getBoardStartup(boardId)).toEqual({
      preset: "dev",
      restoreMode: "layout",
      projectRoot,
    });
  });

  test("POST /board-startup: preset省略時は解決元ごと引き継ぐ（別ディレクトリから叩いても入れ替わらない）", async () => {
    const projectRoot = createProjectWithDevPreset();
    const { mgr } = createServerWithLayouts(LAYOUTS);
    const boardId = mgr.snapshot().workspace.activeBoardId as string;
    mgr.setBoardStartup(boardId, { preset: "dev", restoreMode: "restore", projectRoot });

    // cwdはプロジェクト外。preset省略なので再解決せず、記録済みのprojectRootを使う
    const res = await request("/board-startup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "layout", boardId, cwd: "/elsewhere", trust: true }),
    });

    expect(res.status).toBe(200);
    expect(mgr.getBoardStartup(boardId)).toEqual({
      preset: "dev",
      restoreMode: "layout",
      projectRoot,
    });
  });
});

describe("POST /close-popup, POST /toggle-popup, POST /promote-popup", () => {
  test("close-popup: 開いているポップアップを閉じる。popup無しは409を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const noneRes = await request("/close-popup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(noneRes.status).toBe(409);

    mgr.openPopup();
    const res = await request("/close-popup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mgr.snapshot().workspace.popup).toBeNull();
  });

  test("toggle-popup: 表示/非表示を切り替え、トグル後のvisibleを返す。popup無しは409を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const noneRes = await request("/toggle-popup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(noneRes.status).toBe(409);

    mgr.openPopup();
    const res1 = await request("/toggle-popup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(res1.status).toBe(200);
    expect(await res1.json()).toEqual({ ok: true, visible: false });

    const res2 = await request("/toggle-popup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(res2.status).toBe(200);
    expect(await res2.json()).toEqual({ ok: true, visible: true });
  });

  test("promote-popup: フォーカス中タイルへ編入しtileId/tabIdを返す。popup無しは409を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const tileId = (mgr.snapshot().workspace.board!.layout as TileLeaf).id;
    serve(mgr);

    const noneRes = await request("/promote-popup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(noneRes.status).toBe(409);

    const popupTabId = mgr.openPopup() as string;
    const res = await request("/promote-popup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, tileId, tabId: popupTabId });
    expect(mgr.snapshot().workspace.popup).toBeNull();
    const leaf = mgr.snapshot().workspace.board!.layout as TileLeaf;
    expect(leaf.tabIds).toContain(popupTabId);
  });
});

/** fetchのPromiseがまだ解決していないことを確認する（ok:trueだと待ち続けてしまうため） */
async function expectPending(promise: Promise<unknown>): Promise<void> {
  const timeoutSentinel = Symbol("timeout");
  const raceResult = await Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve(timeoutSentinel), 50)),
  ]);
  expect(raceResult).toBe(timeoutSentinel);
}

describe("POST /popup", () => {
  test("ポップアップを開きtabIdを返す。既に開いている場合は409を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/popup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: true; tabId: string };
    expect(body.ok).toBe(true);
    expect(mgr.snapshot().workspace.popup?.tabId).toBe(body.tabId);

    const dupRes = await request("/popup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(dupRes.status).toBe(409);
  });

  test("wait未指定の場合、popupを開いたまま即座にレスポンスを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/popup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "echo hi" }),
    });
    expect(res.status).toBe(200);
    // waitしていないので、コマンドの終了を待たずpopupは開いたまま
    expect(mgr.snapshot().workspace.popup).not.toBeNull();
  });

  test("wait:trueの場合、コマンドが終了する（PTYのonExit発火）までレスポンスを遅らせる", async () => {
    const { mgr, sessionOpts } = createTestWorkspaceManager();
    serve(mgr);

    const fetchPromise = request("/popup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "fzf", wait: true }),
    });
    await expectPending(fetchPromise);
    expect(mgr.snapshot().workspace.popup).not.toBeNull();
    // PTYはopenPopup直後ではなく、webview側の実測サイズが届く最初のhandleResizeで
    // 起動する。実際のwebviewの代わりにここで送ってやる
    const tabId = mgr.snapshot().workspace.popup?.tabId as string;
    mgr.handleResize(tabId, 80, 24, 8, 16);

    // popup用セッションが最後に作られたものとして、PTYの自然終了（onExit発火）を模擬する
    const popupSessionOpts = sessionOpts[sessionOpts.length - 1];
    popupSessionOpts?.onExit?.(0);

    const res = await fetchPromise;
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: true; tabId: string };
    expect(body.ok).toBe(true);
    // onExit経由でpopup.close()が呼ばれ、既に閉じている
    expect(mgr.snapshot().workspace.popup).toBeNull();
  });

  test("wait:trueの場合、手動closeでもレスポンスが解決される", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const fetchPromise = request("/popup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wait: true }),
    });
    await expectPending(fetchPromise);

    mgr.closePopup();

    const res = await fetchPromise;
    expect(res.status).toBe(200);
    expect(((await res.json()) as { ok: true }).ok).toBe(true);
  });

  test("wait:trueの場合、タブへの昇格でもレスポンスが解決される", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const fetchPromise = request("/popup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wait: true }),
    });
    await expectPending(fetchPromise);

    mgr.promotePopup();

    const res = await fetchPromise;
    expect(res.status).toBe(200);
    expect(((await res.json()) as { ok: true }).ok).toBe(true);
  });

  test("wait以外の不正な型は400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/popup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wait: "yes" }),
    });
    expect(res.status).toBe(400);
  });

  test("captureStdout:trueの場合、コマンドの標準出力をキャプチャしてstdoutで返す（waitは暗黙で有効）", async () => {
    const { mgr, sessionOpts, captureFiles } = createTestWorkspaceManager();
    serve(mgr);

    const fetchPromise = request("/popup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "fzf", captureStdout: true }),
    });
    await expectPending(fetchPromise);
    // PTYはopenPopup直後ではなく、webview側の実測サイズが届く最初のhandleResizeで
    // 起動する。実際のwebviewの代わりにここで送ってやる
    const tabId = mgr.snapshot().workspace.popup?.tabId as string;
    mgr.handleResize(tabId, 80, 24, 8, 16);

    const popupSessionOpts = sessionOpts[sessionOpts.length - 1];
    const captureFile = popupSessionOpts?.captureStdoutTo;
    expect(typeof captureFile).toBe("string");
    // PTY内のコマンドがcaptureStdoutToへ書き込む挙動を模擬する（実際のリダイレクトはpty.ts側）
    captureFiles.set(captureFile as string, new TextEncoder().encode("selected-file.txt"));
    popupSessionOpts?.onExit?.(0);

    const res = await fetchPromise;
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: true; tabId: string; stdout: string };
    expect(body.ok).toBe(true);
    expect(body.stdout).toBe("selected-file.txt");
    expect(captureFiles.size).toBe(0);
  });

  test("captureStdout:trueかつcommand未指定は400を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await request("/popup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ captureStdout: true }),
    });
    expect(res.status).toBe(400);
  });
});

describe("ウィンドウ（複数OSウィンドウ）", () => {
  function createFakeSession(): TerminalSession {
    return {
      write: () => {},
      runCommandWhenReady: () => {},
      paste: () => {},
      mouseEvent: () => {},
      resize: () => false,
      setCellSize: () => {},
      setMaxScrollback: () => {},
      scroll: () => {},
      scrollToTop: () => {},
      scrollToBottom: () => {},
      jumpPrompt: () => false,
      renderState: () => ({
        kind: "terminal",
        html: "",
        cursorX: 0,
        cursorY: 0,
        cursorVisible: true,
        cursorShape: "block",
        viewportPinned: true,
        viewportOffset: 0,
        mouseTracking: false,
        mouseAnyMotion: false,
        mouseShape: "text",
        renderHeld: false,
        paletteCss: null,
        copyMode: null,
        kittyPlacements: [],
        kittyImages: [],
      }),
      dumpText: () => "",
      getRunningCommand: () => null,
      showNotice: () => {},
      isCopyMode: () => false,
      enterCopyMode: () => {},
      exitCopyMode: () => {},
      handleCopyModeKey: () => false,
      setCallbacks: () => {},
      dispose: () => {},
    };
  }

  function createTestWindowManager() {
    return createWindowManager({
      platform: "linux",
      initialCols: 80,
      initialRows: 24,
      onDirty: () => {},
      onWindowOpened: () => {},
      onWindowClosed: () => {},
      onAllWindowsClosed: () => {},
      createSession: () => createFakeSession(),
    });
  }

  /** WindowManagerはWorkspaceManagerとしても振る舞うため、両方の引数へ同じものを渡す */
  function startServer(wm: ReturnType<typeof createTestWindowManager>) {
    return serve(
      wm,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      wm,
    );
  }

  /** そのウィンドウのフォーカス中タイルのアクティブタブ */
  function focusedTabId(wm: ReturnType<typeof createTestWindowManager>, windowId: string): string {
    return wm.getActiveTabId(wm.getFocusedTileId(windowId) as string) as string;
  }

  function post(path: string, body: unknown, tabId?: string) {
    return request(path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(tabId ? { "x-niwaterm-tab-id": tabId } : {}),
      },
      body: JSON.stringify(body),
    });
  }

  function get(path: string, tabId?: string) {
    return request(path, tabId ? { headers: { "x-niwaterm-tab-id": tabId } } : {});
  }

  test("/windowsが開いているウィンドウを返し、/new-windowで増える", async () => {
    const wm = createTestWindowManager();
    startServer(wm);

    const before = (await (await get("/windows")).json()) as {
      windows: { windowId: string; persistent: boolean }[];
    };
    expect(before.windows).toHaveLength(1);
    expect(before.windows[0].persistent).toBe(true);

    const res = await post("/new-window", {});
    expect(res.status).toBe(200);
    const created = (await res.json()) as { ok: true; windowId: string };

    const after = (await (await get("/windows")).json()) as {
      windows: { windowId: string; persistent: boolean }[];
    };
    expect(after.windows).toHaveLength(2);
    expect(after.windows[1]).toMatchObject({ windowId: created.windowId, persistent: false });
  });

  test("/close-windowで閉じ、存在しないidは404", async () => {
    const wm = createTestWindowManager();
    startServer(wm);
    const created = (await (await post("/new-window", {})).json()) as { windowId: string };

    expect((await post("/close-window", { windowId: created.windowId })).status).toBe(200);
    expect((await post("/close-window", { windowId: created.windowId })).status).toBe(404);
    expect(wm.listWindows()).toHaveLength(1);
  });

  test("/listは呼び出し元タブが載っているウィンドウのワークスペースだけを返す", async () => {
    const wm = createTestWindowManager();
    startServer(wm);
    const mainTabId = focusedTabId(wm, wm.mainWindowId);
    const created = (await (await post("/new-window", {})).json()) as { windowId: string };
    // 一時ウィンドウ側にだけワークスペースを増やす
    wm.newWorkspace(undefined, created.windowId);

    const scoped = (await (await get("/list", mainTabId)).json()) as { workspaces: unknown[] };
    expect(scoped.workspaces).toHaveLength(1);

    // ヘッダ無し（niwatermの外からの実行）は最後にフォーカスされたウィンドウ＝一時ウィンドウ
    const focused = (await (await get("/list")).json()) as { workspaces: unknown[] };
    expect(focused.workspaces).toHaveLength(2);
  });

  test("/new-workspaceは呼び出し元タブのウィンドウへ作る", async () => {
    const wm = createTestWindowManager();
    startServer(wm);
    const mainTabId = focusedTabId(wm, wm.mainWindowId);
    const created = (await (await post("/new-window", {})).json()) as { windowId: string };

    const res = await post("/new-workspace", {}, mainTabId);
    expect(res.status).toBe(200);
    expect(wm.snapshotOf(wm.mainWindowId)?.workspaceIds).toHaveLength(2);
    expect(wm.snapshotOf(created.windowId)?.workspaceIds).toHaveLength(1);
  });

  test("別ウィンドウのタブもidを指定すれば操作できる", async () => {
    const wm = createTestWindowManager();
    startServer(wm);
    const mainTabId = focusedTabId(wm, wm.mainWindowId);
    const created = (await (await post("/new-window", {})).json()) as { windowId: string };
    const tempTabId = focusedTabId(wm, created.windowId);

    // メインウィンドウのタブから、一時ウィンドウのタブのタブ変数を設定する
    const res = await post(
      "/set-var",
      { tabId: tempTabId, key: "role", value: "editor" },
      mainTabId,
    );
    expect(res.status).toBe(200);
    expect(wm.getTabVar(tempTabId, "role")).toEqual({ found: true, value: "editor" });
  });

  test("/resolve-targetは呼び出し元タブのウィンドウを起点にフォールバックする", async () => {
    const wm = createTestWindowManager();
    startServer(wm);
    const created = (await (await post("/new-window", {})).json()) as { windowId: string };
    const tempTabId = focusedTabId(wm, created.windowId);

    const res = await get(`/resolve-target?tabId=${tempTabId}`);
    const body = (await res.json()) as { ok: true; workspaceId: string; tabId: string };
    expect(body.tabId).toBe(tempTabId);
    expect(body.workspaceId).toBe(wm.getActiveWorkspaceId(created.windowId));
  });
});

describe("POST /status-bar/*", () => {
  /** statusBarOpsはserveの最後の引数なので、間の既定値はundefinedで埋める */
  function createServerWith(ops: StatusBarOps) {
    const { mgr } = createTestWorkspaceManager();
    return serve(
      mgr,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      ops,
    );
  }

  function post(path: string, body: unknown) {
    return request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  function recordingOps() {
    const refreshed: Array<string | undefined> = [];
    const toggled: Array<boolean | undefined> = [];
    const ops: StatusBarOps = {
      refresh(itemId) {
        refreshed.push(itemId);
        return itemId === "missing" ? { ok: false, error: "not found" } : { ok: true };
      },
      toggle(visible) {
        toggled.push(visible);
        return { ok: true, visible: visible ?? false };
      },
    };
    return { ops, refreshed, toggled };
  }

  test("refreshはitemIdを省略でき、未知のidは404を返す", async () => {
    const { ops, refreshed } = recordingOps();
    createServerWith(ops);

    expect((await post("/status-bar/refresh", {})).status).toBe(200);
    expect((await post("/status-bar/refresh", { itemId: "git" })).status).toBe(200);
    const missing = await post("/status-bar/refresh", { itemId: "missing" });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ ok: false, error: "not found" });
    expect((await post("/status-bar/refresh", { itemId: 1 })).status).toBe(400);
    expect(refreshed).toEqual([undefined, "git", "missing"]);
  });

  test("toggleはvisibleを省略でき、真偽値以外は400を返す", async () => {
    const { ops, toggled } = recordingOps();
    createServerWith(ops);

    const res = await post("/status-bar/toggle", { visible: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, visible: true });
    expect((await post("/status-bar/toggle", {})).status).toBe(200);
    expect((await post("/status-bar/toggle", { visible: "on" })).status).toBe(400);
    expect(toggled).toEqual([true, undefined]);
  });

  test("statusBarOpsを渡さないとエラーを返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);

    const res = await post("/status-bar/toggle", {});
    expect(res.status).toBe(409);
    expect((await res.json()).ok).toBe(false);
  });
});

describe("経路の振り分け", () => {
  test("知らないパス・メソッド違いは404を返し、アプリ名ヘッダも付ける", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr);
    const unknown = await request("/no-such-command");
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get("x-niwaterm-app-variant")).toBe(APP_VARIANT);
    expect((await request("/new-workspace")).status).toBe(404);
  });

  test("GUIの機能を頼めるGUIが居なければ503を返す", async () => {
    const { mgr } = createTestWorkspaceManager();
    const unavailable = async () => {
      throw new GuiUnavailableError();
    };
    serve(mgr, undefined, undefined, undefined, undefined, undefined, undefined, unavailable);
    const res = await request("/font-size", {
      method: "POST",
      body: JSON.stringify({ action: "increase" }),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: "no GUI is attached" });
  });

  test("処理の途中で例外が出ても、応答は500として返る", async () => {
    const { mgr } = createTestWorkspaceManager();
    serve(mgr, () => {
      throw new Error("壊れた設定");
    });
    const log = captureConsoleError();
    try {
      const tileId = mgr.getFocusedTileId();
      const res = await request("/new-tab", {
        method: "POST",
        body: JSON.stringify({ tileId, customView: true }),
      });
      expect(res.status).toBe(500);
      expect(log.lines).toEqual(["Error: 壊れた設定"]);
    } finally {
      log.restore();
    }
  });
});
