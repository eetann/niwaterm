import { describe, expect, test } from "./testing";
import {
  isCustomBindingRef,
  type KeybindingsConfig,
  type NiwaBellEvent,
  type NiwaLinkEvent,
  type ShellProfile,
} from "@niwaterm/config";
import { listLeaves, type TileLeaf, type TileNode } from "./tile-layout";
import { createNiwaApi, type ShellRunOptions } from "./niwa-api";
import type { TerminalSession, TerminalSessionOptions } from "./terminal-session";
import {
  createWorkspaceManager,
  type WorkspaceManager,
  type WorkspaceManagerOptions,
} from "./workspace-manager";

/**
 * PTY起動はwebview側の実測cols/rowsが届く（handleResize）まで保留される設計。
 * テストではcreateWorkspaceManager直後にこれを呼び、pending中の全タブへダミーのcols/rowsを
 * 送ってPTY起動を確定させる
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

/** テスト内でniwa.keybindに渡した関数ハンドラのidを取り出す */
function customHandlerId(config: KeybindingsConfig, key: string): string {
  const target = config.bindings?.[key];
  if (!isCustomBindingRef(target)) {
    throw new Error(
      `expected a custom BindingTarget for key "${key}", got: ${JSON.stringify(target)}`,
    );
  }
  return target.id;
}

/** 生成された全セッションのoptsをsessionOptsへ記録する（popupのcaptureStdoutTo・onExitの検証用） */
function createFakeSessionFactory(sessionOpts: TerminalSessionOptions[] = []) {
  const factory = (opts: TerminalSessionOptions): TerminalSession => {
    sessionOpts.push(opts);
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
      setCallbacks: () => {},
      jumpPrompt: () => false,
      isCopyMode: () => false,
      enterCopyMode: () => {},
      exitCopyMode: () => {},
      handleCopyModeKey: () => false,
      dispose: () => {},
    };
  };
  return factory;
}

function createTestSetup(
  overrides: Partial<WorkspaceManagerOptions> = {},
  getShellProfiles: () => ShellProfile[] = () => [],
  depsOverrides: Partial<Parameters<typeof createNiwaApi>[0]> = {},
) {
  const sessionOpts: TerminalSessionOptions[] = [];
  const workspaceManager = createWorkspaceManager({
    initialCols: 80,
    initialRows: 24,
    onDirty: () => {},
    onAllWorkspacesClosed: () => {},
    createSession: createFakeSessionFactory(sessionOpts),
    ...overrides,
  });
  const api = createNiwaApi({
    workspaceManager,
    getShellProfiles,
    clipboard: { read: async () => "", write: () => {} },
    runShell: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    now: () => 0,
    getShellRunEnv: () => ({}),
    getDefaultShell: () => "bash",
    sendNotification: () => {},
    reloadConfig: async () => {},
    openLinkExternal: () => {},
    getLinkOpen: () => "external" as const,
    ...depsOverrides,
  });
  return { workspaceManager, sessionOpts, ...api };
}

describe("niwa.keybind / niwa.prefix / niwa.unbind（登録フェーズ）", () => {
  test("文字列アクションはBindingTargetとしてそのまま登録される", () => {
    const { niwa, extractKeybindingsConfig } = createTestSetup();
    niwa.keybind("d", "split-horizontal");
    expect(extractKeybindingsConfig().bindings?.["d"]).toBe("split-horizontal");
  });

  test("関数ハンドラはkind:customのBindingTargetに変換され、一意なidが振られる", () => {
    const { niwa, extractKeybindingsConfig } = createTestSetup();
    niwa.keybind("d", () => {});
    niwa.keybind("w", () => {});
    const config = extractKeybindingsConfig();
    const d = config.bindings?.["d"];
    const w = config.bindings?.["w"];
    expect(d).toMatchObject({ kind: "custom" });
    expect(w).toMatchObject({ kind: "custom" });
    expect((d as { id: string }).id).not.toBe((w as { id: string }).id);
  });

  test("noPrefix:trueはdirectテーブルに登録される", () => {
    const { niwa, extractKeybindingsConfig } = createTestSetup();
    niwa.keybind("cmd+shift+c", "copy-selection", { noPrefix: true });
    const config = extractKeybindingsConfig();
    expect(config.bindings?.["cmd+shift+c"]).toBeUndefined();
    expect(config.direct?.["cmd+shift+c"]).toBe("copy-selection");
  });

  test('mode:"copy"・"copy-search"はコピーモードの表へ登録され、unbindも同じmodeで消せる', () => {
    const { niwa, extractKeybindingsConfig } = createTestSetup();
    niwa.keybind("ctrl+v", "copy-select-char", { mode: "copy" });
    niwa.keybind("tab", "copy-search-confirm", { mode: "copy-search", description: "確定" });
    niwa.keybind("x", () => {}, { mode: "copy" });
    let config = extractKeybindingsConfig();
    expect(config.bindings?.["ctrl+v"]).toBeUndefined();
    expect(config.copyMode?.["ctrl+v"]).toBe("copy-select-char");
    expect(config.copyMode?.["x"]).toMatchObject({ kind: "custom" });
    expect(config.copyModeSearch?.["tab"]).toEqual({
      target: "copy-search-confirm",
      description: "確定",
    });
    niwa.unbind("ctrl+v", { mode: "copy" });
    config = extractKeybindingsConfig();
    expect(config.copyMode?.["ctrl+v"]).toBeUndefined();
  });

  test("同じkeyへの再登録は後勝ちで上書きされる", () => {
    const { niwa, extractKeybindingsConfig } = createTestSetup();
    niwa.keybind("d", "split-horizontal");
    niwa.keybind("d", "close-tile");
    expect(extractKeybindingsConfig().bindings?.["d"]).toBe("close-tile");
  });

  test("unbindで登録済みのバインドを消せる", () => {
    const { niwa, extractKeybindingsConfig } = createTestSetup();
    niwa.keybind("d", "split-horizontal");
    niwa.unbind("d");
    expect(extractKeybindingsConfig().bindings?.["d"]).toBeUndefined();
  });

  test("niwa.prefixで指定したprefixが反映される", () => {
    const { niwa, extractKeybindingsConfig } = createTestSetup();
    niwa.prefix("cmd+j");
    expect(extractKeybindingsConfig().prefix).toBe("cmd+j");
  });

  test("repeat:trueを付けたバインドは{target, repeat:true}として登録される", () => {
    const { niwa, extractKeybindingsConfig } = createTestSetup();
    niwa.keybind("h", "resize-left", { repeat: true });
    expect(extractKeybindingsConfig().bindings?.["h"]).toEqual({
      target: "resize-left",
      repeat: true,
    });
  });

  test("repeat・description未指定はプレーンなBindingTargetのまま登録される", () => {
    const { niwa, extractKeybindingsConfig } = createTestSetup();
    niwa.keybind("d", "split-horizontal");
    expect(extractKeybindingsConfig().bindings?.["d"]).toBe("split-horizontal");
  });

  test("descriptionを付けたバインドは{target, description}として登録される", () => {
    const { niwa, extractKeybindingsConfig } = createTestSetup();
    niwa.keybind("r", () => {}, { description: "設定をリロードする" });
    const entry = extractKeybindingsConfig().bindings?.["r"];
    expect(entry).toEqual({
      target: { kind: "custom", id: expect.any(String) },
      description: "設定をリロードする",
    });
  });

  test("niwa.repeatTimeoutで指定した値が反映される", () => {
    const { niwa, extractKeybindingsConfig } = createTestSetup();
    niwa.repeatTimeout(300);
    expect(extractKeybindingsConfig().repeatTimeoutMs).toBe(300);
  });

  test("niwa.repeatTimeout未呼び出しはundefinedのまま（呼び出し側でデフォルト解決する）", () => {
    const { extractKeybindingsConfig } = createTestSetup();
    expect(extractKeybindingsConfig().repeatTimeoutMs).toBeUndefined();
  });
});

describe("runHandler（RPC経由でのcustomハンドラ実行）", () => {
  test("登録した関数ハンドラがniwaを引数に呼ばれる", async () => {
    const { niwa, extractKeybindingsConfig, runHandler } = createTestSetup();
    let receivedNiwa: unknown;
    niwa.keybind("d", (n) => {
      receivedNiwa = n;
    });
    const id = customHandlerId(extractKeybindingsConfig(), "d");
    await runHandler(id);
    expect(receivedNiwa).toBe(niwa);
  });

  test("非同期ハンドラの完了を待てる", async () => {
    const { niwa, extractKeybindingsConfig, runHandler } = createTestSetup();
    let done = false;
    niwa.keybind("d", async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      done = true;
    });
    const id = customHandlerId(extractKeybindingsConfig(), "d");
    await runHandler(id);
    expect(done).toBe(true);
  });

  test("未知のidは黙って何もしない", async () => {
    const { runHandler } = createTestSetup();
    await expect(runHandler("no-such-handler")).resolves.toBeUndefined();
  });
});

describe("niwa.tile", () => {
  test("current()はフォーカス中タイルのidを返す", () => {
    const { niwa, workspaceManager } = createTestSetup();
    const tileId = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf).id;
    expect(niwa.tile.current()?.id).toBe(tileId);
  });

  test("split()はworkspaceManager.splitTileへ委譲し、新しいtileId/tabIdを返す", () => {
    const { niwa, workspaceManager } = createTestSetup();
    const before = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf).id;
    const result = niwa.tile.split({ orientation: "vertical" });
    expect(result).not.toBeNull();
    expect(result?.tileId).not.toBe(before);
  });

  test("close()はフォーカス中タイルのアクティブタブを閉じる", () => {
    const { niwa, workspaceManager } = createTestSetup();
    const tileId = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf).id;
    niwa.tile.split({ orientation: "vertical" });
    workspaceManager.focusTile(tileId);
    niwa.tile.close();
    // 元のタイルは1タブしかなかったため、閉じるとタイル自体が消える（残り1タイルへ畳まれる）
    expect(workspaceManager.snapshot().workspace.board!.layout.kind).toBe("leaf");
  });

  test("resize()はフォーカス中タイルをdirection方向へ拡大し、trueを返す", () => {
    const { niwa, workspaceManager } = createTestSetup();
    const tileId = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf).id;
    niwa.tile.split({ orientation: "vertical" }); // row split, ratio 0.5
    workspaceManager.focusTile(tileId);
    expect(niwa.tile.resize({ direction: "right", amount: 0.1 })).toBe(true);
    const tree = workspaceManager.snapshot().workspace.board!.layout as TileNode & {
      kind: "split";
    };
    expect(tree.ratio).toBeCloseTo(0.6);
  });

  test("resize()は軸が一致する祖先splitが無い場合はfalse", () => {
    const { niwa, workspaceManager } = createTestSetup();
    const tileId = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf).id;
    niwa.tile.split({ orientation: "vertical" }); // rowのみ、column方向は無い
    workspaceManager.focusTile(tileId);
    expect(niwa.tile.resize({ direction: "up" })).toBe(false);
  });

  test("zoom()はフォーカス中タイルのズームを切り替え、トグル後の状態を返す", () => {
    const { niwa, workspaceManager } = createTestSetup();
    const tileId = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf).id;
    expect(niwa.tile.zoom()).toBe(true);
    expect(workspaceManager.snapshot().workspace.board!.zoomedTileId).toBe(tileId);
    expect(niwa.tile.zoom()).toBe(false);
    expect(workspaceManager.snapshot().workspace.board!.zoomedTileId).toBeNull();
  });
});

describe("niwa.tab", () => {
  test("current()はフォーカス中タイルのアクティブタブのtabIdを返す", () => {
    const { niwa, workspaceManager } = createTestSetup();
    const tabId = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf)
      .tabIds[0] as string;
    expect(niwa.tab.current()?.tabId).toBe(tabId);
  });

  test("createはフォーカス中タイルへ新規タブを作る", () => {
    const { niwa, workspaceManager } = createTestSetup();
    const result = niwa.tab.create();
    expect(result).not.toBeNull();
    expect(workspaceManager.hasTab(result?.tabId ?? "")).toBe(true);
  });

  test("createにurlを渡すと指定タイルへそのURLのブラウザタブを作る", () => {
    const { niwa, workspaceManager } = createTestSetup();
    const tileId = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf).id;
    const tabId = niwa.tab.create({ tileId, url: "https://example.com" })?.tabId as string;
    const leaf = workspaceManager.snapshot().workspace.board!.layout as TileLeaf;
    expect(leaf.tabIds).toContain(tabId);
    expect(workspaceManager.snapshot().workspace.board!.tabs[tabId]).toEqual({
      kind: "browser",
      url: "https://example.com",
    });
  });

  test("var.set/getでタブ変数を読み書きできる", () => {
    const { niwa, workspaceManager } = createTestSetup();
    const tabId = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf)
      .tabIds[0] as string;
    expect(niwa.tab.var.get(tabId, "role")).toBeUndefined();
    niwa.tab.var.set(tabId, "role", "editor");
    expect(niwa.tab.var.get(tabId, "role")).toBe("editor");
  });

  test("var.findは全ワークスペース・タイルを横断して一致するtabIdを返す", () => {
    const { niwa, workspaceManager } = createTestSetup();
    const tabA = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf)
      .tabIds[0] as string;
    const tabB = niwa.tab.create()?.tabId as string;
    niwa.workspace.create();
    const tabC = niwa.tab.current()?.tabId as string;

    niwa.tab.var.set(tabA, "role", "editor");
    niwa.tab.var.set(tabB, "role", "shell");
    niwa.tab.var.set(tabC, "role", "editor");

    expect(niwa.tab.var.find("role", "editor").sort()).toEqual([tabA, tabC].sort());
    expect(niwa.tab.var.find("role", "no-such-value")).toEqual([]);
  });

  test("showは所属ワークスペースへの切替・タイルフォーカス・タブアクティブ化をまとめて行う", () => {
    const { niwa, workspaceManager } = createTestSetup();
    const firstWorkspaceId = niwa.workspace.current();
    const firstTileId = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf).id;
    const targetTabId = niwa.tab.create()?.tabId as string;
    niwa.workspace.create(); // 以後、firstWorkspaceIdは非アクティブ

    expect(niwa.tab.show(targetTabId)).toBe(true);
    expect(niwa.workspace.current()).toBe(firstWorkspaceId);
    expect(workspaceManager.getActiveTabId(firstTileId)).toBe(targetTabId);
  });

  test("showは存在しないtabIdならfalse", () => {
    const { niwa } = createTestSetup();
    expect(niwa.tab.show("no-such-tab")).toBe(false);
  });

  test("respawnは既存タブを再起動し、trueを返す", () => {
    const { niwa, workspaceManager } = createTestSetup();
    resolvePending(workspaceManager);
    const tabId = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf)
      .tabIds[0] as string;
    expect(niwa.tab.respawn(tabId)).toBe(true);
    expect(workspaceManager.hasTab(tabId)).toBe(true);
  });

  test("respawnは未知のshellProfileならfalseを返す", () => {
    const { niwa, workspaceManager } = createTestSetup();
    const tabId = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf)
      .tabIds[0] as string;
    expect(niwa.tab.respawn(tabId, { shellProfile: "no-such-profile" })).toBe(false);
  });

  test("respawnは存在しないtabIdならfalse", () => {
    const { niwa } = createTestSetup();
    expect(niwa.tab.respawn("no-such-tab")).toBe(false);
  });
});

describe("niwa.popup", () => {
  /**
   * PTYはopenPopup直後ではなく、webview側の実測サイズが届く最初のhandleResizeで起動する。
   * 実際のwebviewの代わりにテスト側から送り、起動したセッションのoptsを返す
   */
  function spawnPopupSession(
    workspaceManager: WorkspaceManager,
    sessionOpts: TerminalSessionOptions[],
  ): TerminalSessionOptions {
    const tabId = workspaceManager.snapshot().workspace.popup?.tabId;
    expect(tabId).toBeDefined();
    workspaceManager.handleResize(tabId as string, 80, 24, 8, 16);
    const opts = sessionOpts[sessionOpts.length - 1];
    expect(opts).toBeDefined();
    return opts as TerminalSessionOptions;
  }

  test("popup.runはcaptureStdout付きでポップアップを開き、閉じた時点で標準出力を返す", async () => {
    const files = new Map<string, Uint8Array>();
    const { niwa, workspaceManager, sessionOpts } = createTestSetup({
      popupCaptureFiles: {
        pathFor: (tabId) => `/tmp/${tabId}.out`,
        take(path) {
          const bytes = files.get(path) ?? null;
          files.delete(path);
          return bytes;
        },
      },
    });
    const pending = niwa.popup.run("ghq-select", { width: 80, height: 80, cwd: "/tmp" });

    const popupOpts = spawnPopupSession(workspaceManager, sessionOpts);
    expect(popupOpts.command).toBe("ghq-select");
    expect(popupOpts.cwd).toBe("/tmp");
    const captureFile = popupOpts.captureStdoutTo;
    expect(typeof captureFile).toBe("string");

    // PTY内のコマンドがcaptureStdoutToへ書き込む挙動を模擬する（実際のリダイレクトはpty.ts側）
    files.set(
      captureFile as string,
      new TextEncoder().encode("ctrl-o\n/Users/me/ghq/github.com/eetann/niwaterm\n"),
    );
    popupOpts.onExit?.(0);

    expect(await pending).toBe("ctrl-o\n/Users/me/ghq/github.com/eetann/niwaterm\n");
    expect(files.size).toBe(0);
  });

  test("popup.runはコマンドが何も出力しなかった場合、空文字列を返す", async () => {
    const { niwa, workspaceManager, sessionOpts } = createTestSetup();
    const pending = niwa.popup.run("ghq-select");
    const popupOpts = spawnPopupSession(workspaceManager, sessionOpts);
    popupOpts.onExit?.(0);
    expect(await pending).toBe("");
  });

  test("popup.runは既にポップアップが開いている場合nullを返す", async () => {
    const { niwa } = createTestSetup();
    expect(niwa.popup.open({ command: "lazygit" })).not.toBeNull();
    expect(await niwa.popup.run("ghq-select")).toBeNull();
  });
});

describe("niwa.board", () => {
  test("createでアクティブなワークスペースにBoardが増え、そのBoardがアクティブになる", () => {
    const { niwa, workspaceManager } = createTestSetup();
    const before = workspaceManager.snapshot().workspace.boards.length;
    const boardId = niwa.board.create();
    expect(boardId).not.toBeNull();
    const snapshot = workspaceManager.snapshot();
    expect(snapshot.workspace.boards.length).toBe(before + 1);
    expect(snapshot.workspace.activeBoardId).toBe(boardId as string);
  });

  test("createのcwdは新しいBoardの最初のタブへ渡される", () => {
    const { niwa, workspaceManager, sessionOpts } = createTestSetup();
    niwa.board.create("/Users/me/ghq/github.com/eetann/niwaterm");
    // PTY起動はwebview側の実測サイズが届くまで保留されるため、ここで確定させる
    resolvePending(workspaceManager);
    expect(sessionOpts[sessionOpts.length - 1]?.cwd).toBe(
      "/Users/me/ghq/github.com/eetann/niwaterm",
    );
  });
});

describe("niwa.board.move", () => {
  test("moveで所属ワークスペース内の指定indexへ移動する", () => {
    const { niwa, workspaceManager } = createTestSetup();
    const firstId = workspaceManager.snapshot().workspace.activeBoardId as string;
    const secondId = niwa.board.create() as string;
    expect(niwa.board.move(firstId, 1)).toBe(true);
    expect(workspaceManager.snapshot().workspace.boardIds).toEqual([secondId, firstId]);
  });

  test("moveで存在しないidを渡すとfalse", () => {
    const { niwa } = createTestSetup();
    expect(niwa.board.move("no-such-board", 0)).toBe(false);
  });
});

describe("niwa.workspace", () => {
  test("createで新しいワークスペースが増える", () => {
    const { niwa, workspaceManager } = createTestSetup();
    const before = workspaceManager.snapshot().workspaceIds.length;
    niwa.workspace.create();
    expect(workspaceManager.snapshot().workspaceIds.length).toBe(before + 1);
  });

  test("switchで存在しないidを渡すとfalse", () => {
    const { niwa } = createTestSetup();
    expect(niwa.workspace.switch("no-such-workspace")).toBe(false);
  });

  test("moveで指定indexへ移動する", () => {
    const { niwa, workspaceManager } = createTestSetup();
    const firstId = workspaceManager.snapshot().activeWorkspaceId;
    const secondId = niwa.workspace.create();
    expect(niwa.workspace.move(firstId, 1)).toBe(true);
    expect(workspaceManager.snapshot().workspaceIds).toEqual([secondId, firstId]);
  });

  test("moveで存在しないidを渡すとfalse", () => {
    const { niwa } = createTestSetup();
    expect(niwa.workspace.move("no-such-workspace", 0)).toBe(false);
  });

  test("swapで2つのworkspaceの表示順を入れ替え、trueを返す", () => {
    const { niwa, workspaceManager } = createTestSetup();
    const firstId = workspaceManager.snapshot().activeWorkspaceId;
    const secondId = niwa.workspace.create();
    expect(niwa.workspace.swap(firstId, secondId)).toBe(true);
    expect(workspaceManager.snapshot().workspaceIds).toEqual([secondId, firstId]);
  });

  test("swapで存在しないidを渡すとfalse", () => {
    const { niwa, workspaceManager } = createTestSetup();
    const onlyId = workspaceManager.snapshot().activeWorkspaceId;
    expect(niwa.workspace.swap(onlyId, "no-such-workspace")).toBe(false);
  });

  test("listは表示順で全ワークスペースのid/name/activeを返す", () => {
    const { niwa } = createTestSetup();
    const firstId = niwa.workspace.current();
    const secondId = niwa.workspace.create();
    expect(niwa.workspace.list()).toEqual([
      { id: firstId, name: null, active: false },
      { id: secondId, name: null, active: true },
    ]);
  });

  test("currentはアクティブなworkspaceIdを返し、switch後は切り替わる", () => {
    const { niwa } = createTestSetup();
    const firstId = niwa.workspace.current();
    const secondId = niwa.workspace.create();
    expect(niwa.workspace.current()).toBe(secondId);
    niwa.workspace.switch(firstId);
    expect(niwa.workspace.current()).toBe(firstId);
  });
});

describe("niwa.list", () => {
  test("ワークスペースからタブまでを辿れる形で返す", () => {
    const { niwa } = createTestSetup();
    const workspaceId = niwa.workspace.current();
    const tile = niwa.tile.current();
    const tab = niwa.tab.current();
    niwa.tab.var.set(tab?.tabId as string, "role", "editor");

    const [workspace] = niwa.list().workspaces;
    expect(workspace?.id).toBe(workspaceId);
    expect(workspace?.active).toBe(true);
    const board = workspace?.boards[0];
    expect(board?.tiles.map((t) => [t.id, t.focused])).toEqual([[tile?.id as string, true]]);
    expect(board?.tabs).toEqual([
      expect.objectContaining({
        id: tab?.tabId,
        tileId: tile?.id,
        kind: "terminal",
        active: true,
        vars: expect.objectContaining({ role: "editor" }),
      }),
    ]);
  });
});

describe("niwa.sleep", () => {
  test("指定ms後にresolveする", async () => {
    const { niwa } = createTestSetup();
    const start = Date.now();
    await niwa.sleep(10);
    expect(Date.now() - start).toBeGreaterThanOrEqual(9);
  });
});

describe("niwa.notify", () => {
  test("渡したoptsのままsendNotificationへ委譲する", () => {
    const received: unknown[] = [];
    const { niwa } = createTestSetup({}, undefined, {
      sendNotification: (opts) => received.push(opts),
    });
    niwa.notify({ title: "t", body: "b" });
    expect(received).toEqual([{ title: "t", body: "b" }]);
  });
});

describe("niwa.reloadConfig", () => {
  test("reloadConfigの完了を待ってから後続処理へ進める", async () => {
    const calls: string[] = [];
    const { niwa } = createTestSetup({}, undefined, {
      reloadConfig: async () => {
        calls.push("reload");
      },
      sendNotification: () => calls.push("notify"),
    });
    await niwa.reloadConfig();
    niwa.notify({ title: "done" });
    expect(calls).toEqual(["reload", "notify"]);
  });
});

describe('niwa.on("bell") / niwa.bell', () => {
  /** テスト用のベルイベント。tabId以外は既定の処理が見る項目だけ埋める */
  function bellEvent(
    tabId: string,
    state: { windowFocused: boolean; visible: boolean; agentStatus?: string },
  ): NiwaBellEvent {
    return {
      tabId,
      tabName: "build",
      tileId: "tile-0",
      boardId: "board-0",
      workspaceId: "workspace-0",
      windowFocused: state.windowFocused,
      visible: state.visible,
      agentStatus: state.agentStatus ?? null,
    };
  }

  test("ハンドラを登録していなければextractBellHandlerはnullを返す", () => {
    const { extractBellHandler } = createTestSetup();
    expect(extractBellHandler()).toBeNull();
  });

  test("niwa.onで登録したハンドラを取り出せる（同じイベントへの再登録は後勝ち）", () => {
    const { niwa, extractBellHandler } = createTestSetup();
    const first = (): void => {};
    const second = (): void => {};

    niwa.on("bell", first);
    niwa.on("bell", second);

    expect(extractBellHandler()).toBe(second);
  });

  test("niwa.bell.markでタブ変数bellが立ち、clearで消える", () => {
    const { niwa, workspaceManager } = createTestSetup();
    resolvePending(workspaceManager);
    const tabId = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf).activeTabId;

    niwa.bell.mark(tabId);
    expect(workspaceManager.getTabVar(tabId, "bell")).toEqual({ found: true, value: "1" });

    niwa.bell.clear(tabId);
    expect(workspaceManager.getTabVar(tabId, "bell").found).toBe(false);
  });

  test("既定の処理は、今見ているタブならマークを付けるだけで通知しない", () => {
    const notified: string[] = [];
    const { workspaceManager, runDefaultBell } = createTestSetup({}, () => [], {
      sendNotification: (opts) => notified.push(opts.body ?? opts.title),
    });
    resolvePending(workspaceManager);
    const tabId = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf).activeTabId;

    runDefaultBell(bellEvent(tabId, { windowFocused: true, visible: true }));

    expect(workspaceManager.getTabVar(tabId, "bell")).toEqual({ found: true, value: "1" });
    expect(notified).toEqual([]);
  });

  test("ウィンドウがフォーカスされていても、画面に出ていないタブのベルは通知する", () => {
    const notified: string[] = [];
    const { workspaceManager, runDefaultBell } = createTestSetup({}, () => [], {
      sendNotification: (opts) => notified.push(opts.body ?? opts.title),
    });
    resolvePending(workspaceManager);
    const tabId = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf).activeTabId;

    runDefaultBell(bellEvent(tabId, { windowFocused: true, visible: false }));

    expect(notified).toEqual(["build"]);
  });

  test("ウィンドウがフォーカスされていなければ、画面に出ているタブでも通知する", () => {
    const notified: string[] = [];
    const { workspaceManager, runDefaultBell } = createTestSetup({}, () => [], {
      sendNotification: (opts) => notified.push(opts.body ?? opts.title),
    });
    resolvePending(workspaceManager);
    const tabId = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf).activeTabId;

    runDefaultBell(bellEvent(tabId, { windowFocused: false, visible: true }));

    expect(notified).toEqual(["build"]);
  });

  test("作業中のエージェントが鳴らしたベルはマークも通知もしない", () => {
    const notified: string[] = [];
    const { workspaceManager, runDefaultBell } = createTestSetup({}, () => [], {
      sendNotification: (opts) => notified.push(opts.body ?? opts.title),
    });
    resolvePending(workspaceManager);
    const tabId = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf).activeTabId;

    runDefaultBell(
      bellEvent(tabId, { windowFocused: false, visible: false, agentStatus: "working" }),
    );

    expect(workspaceManager.getTabVar(tabId, "bell").found).toBe(false);
    expect(notified).toEqual([]);
  });

  test("応答待ち・完了したエージェントのベルは通常どおり扱う", () => {
    const notified: string[] = [];
    const { workspaceManager, runDefaultBell } = createTestSetup({}, () => [], {
      sendNotification: (opts) => notified.push(opts.body ?? opts.title),
    });
    resolvePending(workspaceManager);
    const tabId = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf).activeTabId;

    runDefaultBell(
      bellEvent(tabId, { windowFocused: false, visible: false, agentStatus: "blocked" }),
    );

    expect(workspaceManager.getTabVar(tabId, "bell")).toEqual({ found: true, value: "1" });
    expect(notified).toEqual(["build"]);
  });

  test("同じタブのベルが続いても通知は間引かれる", () => {
    const notified: string[] = [];
    const { workspaceManager, runDefaultBell } = createTestSetup({}, () => [], {
      sendNotification: (opts) => notified.push(opts.body ?? opts.title),
    });
    resolvePending(workspaceManager);
    const tabId = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf).activeTabId;
    const event = bellEvent(tabId, { windowFocused: false, visible: false });

    runDefaultBell(event);
    runDefaultBell(event);
    runDefaultBell(event);

    expect(notified).toHaveLength(1);
  });

  test("通知にはクリック時の遷移先としてベルが鳴ったタブを載せる", () => {
    const tabIds: (string | undefined)[] = [];
    const { workspaceManager, runDefaultBell } = createTestSetup({}, () => [], {
      sendNotification: (opts) => tabIds.push(opts.tabId),
    });
    resolvePending(workspaceManager);
    const tabId = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf).activeTabId;

    runDefaultBell(bellEvent(tabId, { windowFocused: false, visible: false }));

    expect(tabIds).toEqual([tabId]);
  });
});

describe('niwa.on("open-link") / niwa.link', () => {
  /** テスト用のリンクイベント。開き先の判断が見る項目だけ埋める */
  function linkEvent(url: string, tileId: string): NiwaLinkEvent {
    return { url, text: url, tabId: "tab-0", tileId, cwd: undefined };
  }

  function firstTileId(workspaceManager: WorkspaceManager): string {
    return (workspaceManager.snapshot().workspace.board!.layout as TileLeaf).id;
  }

  test("ハンドラを登録していなければextractLinkHandlerはnullを返す", () => {
    const { extractLinkHandler } = createTestSetup();
    expect(extractLinkHandler()).toBeNull();
  });

  test("niwa.onで登録したハンドラを取り出せる（同じイベントへの再登録は後勝ち）", () => {
    const { niwa, extractLinkHandler } = createTestSetup();
    const first = (): void => {};
    const second = (): void => {};

    niwa.on("open-link", first);
    niwa.on("open-link", second);

    expect(extractLinkHandler()).toBe(second);
  });

  test("bellとopen-linkのハンドラは互いに影響しない", () => {
    const { niwa, extractBellHandler, extractLinkHandler } = createTestSetup();
    const onBell = (): void => {};
    const onLink = (): void => {};

    niwa.on("bell", onBell);
    niwa.on("open-link", onLink);

    expect(extractBellHandler()).toBe(onBell);
    expect(extractLinkHandler()).toBe(onLink);
  });

  test("既定の処理はlink.openがexternalならOS既定のブラウザへ渡す", () => {
    const opened: string[] = [];
    const { workspaceManager, runDefaultOpenLink } = createTestSetup({}, () => [], {
      openLinkExternal: (url) => opened.push(url),
    });
    resolvePending(workspaceManager);

    runDefaultOpenLink(linkEvent("https://example.com", firstTileId(workspaceManager)));

    expect(opened).toEqual(["https://example.com"]);
  });

  test("link.openがbrowser-tabならクリックされたタブと同じタイルへブラウザタブを足す", () => {
    const opened: string[] = [];
    const { workspaceManager, runDefaultOpenLink } = createTestSetup({}, () => [], {
      openLinkExternal: (url) => opened.push(url),
      getLinkOpen: () => "browser-tab",
    });
    resolvePending(workspaceManager);
    const tileId = firstTileId(workspaceManager);
    const before = (workspaceManager.snapshot().workspace.board!.layout as TileLeaf).tabIds.length;

    runDefaultOpenLink(linkEvent("https://example.com", tileId));

    const leaf = workspaceManager.snapshot().workspace.board!.layout as TileLeaf;
    expect(leaf.tabIds).toHaveLength(before + 1);
    expect(opened).toEqual([]);
  });

  test("browser-tabでもmailto:は外部で開く（ブラウザタブでは扱えないため）", () => {
    const opened: string[] = [];
    const { workspaceManager, runDefaultOpenLink } = createTestSetup({}, () => [], {
      openLinkExternal: (url) => opened.push(url),
      getLinkOpen: () => "browser-tab",
    });
    resolvePending(workspaceManager);

    runDefaultOpenLink(linkEvent("mailto:user@example.com", firstTileId(workspaceManager)));

    expect(opened).toEqual(["mailto:user@example.com"]);
  });

  test("browser-tabでもタイルが見つからなければ外部で開く", () => {
    const opened: string[] = [];
    const { workspaceManager, runDefaultOpenLink } = createTestSetup({}, () => [], {
      openLinkExternal: (url) => opened.push(url),
      getLinkOpen: () => "browser-tab",
    });
    resolvePending(workspaceManager);

    runDefaultOpenLink(linkEvent("https://example.com", "tile-does-not-exist"));

    expect(opened).toEqual(["https://example.com"]);
  });

  test("niwa.link.openExternalはlink.openの設定に関わらず外部で開く", () => {
    const opened: string[] = [];
    const { niwa } = createTestSetup({}, () => [], {
      openLinkExternal: (url) => opened.push(url),
      getLinkOpen: () => "browser-tab",
    });

    niwa.link.openExternal("https://example.com");

    expect(opened).toEqual(["https://example.com"]);
  });
});

describe("niwa.shell.run", () => {
  function createShellSetup(profiles: ShellProfile[] = []) {
    const calls: { command: string; opts: ShellRunOptions }[] = [];
    const setup = createTestSetup({}, () => profiles, {
      getShellRunEnv: () => ({ NIWATERM_SOCKET: "/tmp/niwaterm.sock" }),
      runShell: async (command, opts) => {
        calls.push({ command, opts });
        return { exitCode: 0, stdout: "hi", stderr: "" };
      },
    });
    return { ...setup, calls };
  }

  test("shellProfileのシェルで実行し、結果をそのまま返す", async () => {
    const { niwa, calls } = createShellSetup([{ id: "fish", name: "fish", command: "/bin/fish" }]);
    const result = await niwa.shell.run("echo hi", { shellProfile: "fish", cwd: "/work" });
    expect(result).toEqual({ exitCode: 0, stdout: "hi", stderr: "" });
    expect(calls).toEqual([
      {
        command: "echo hi",
        opts: {
          shell: "/bin/fish",
          cwd: "/work",
          env: { NIWATERM_SOCKET: "/tmp/niwaterm.sock" },
        },
      },
    ]);
  });

  test("shellProfile省略時はgetDefaultShell()（shell.default設定）にフォールバックする", async () => {
    const { niwa, calls } = createShellSetup();
    await niwa.shell.run("echo hi");
    expect(calls[0]?.opts.shell).toBe("bash");
  });

  test("envはCLIの接続先より優先される", async () => {
    const { niwa, calls } = createShellSetup();
    await niwa.shell.run("echo hi", { env: { NIWATERM_SOCKET: "/other.sock", FOO: "1" } });
    expect(calls[0]?.opts.env).toEqual({ NIWATERM_SOCKET: "/other.sock", FOO: "1" });
  });

  test("未知のshellProfileなら実行せず、exitCode 1とエラーメッセージを返す", async () => {
    const { niwa, calls } = createShellSetup();
    const result = await niwa.shell.run("echo hi", { shellProfile: "no-such-profile" });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("unknown shellProfileId");
    expect(calls).toEqual([]);
  });
});

describe("niwa.clipboard", () => {
  test("書き込みと読み出しをOSのクリップボードへ渡す", async () => {
    const written: string[] = [];
    const { niwa } = createTestSetup({}, undefined, {
      clipboard: { read: async () => "貼り付け", write: (text) => written.push(text) },
    });
    niwa.clipboard.write("コピー");
    expect(written).toEqual(["コピー"]);
    expect(await niwa.clipboard.read()).toBe("貼り付け");
  });
});
