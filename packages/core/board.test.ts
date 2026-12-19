import { describe, expect, test } from "./testing";
import type { PersistedTab, RestoredTreeMeta } from "./persistence";
import type {
  TerminalSession,
  TerminalSessionCallbacks,
  TerminalSessionOptions,
} from "./terminal-session";
import {
  listLeaves,
  type TabId,
  type TileLeaf,
  type TileNode,
  type TileSplit,
} from "./tile-layout";
import { BELL_TAB_VAR, createBoard, type Board, type BoardOptions } from "./board";

function idGen(prefix: string): () => string {
  let n = 0;
  return () => `${prefix}-${n++}`;
}

/**
 * PTY起動はwebview側の実測cols/rowsが届く（handleResize）まで保留される設計。
 * テストではcreateBoard/splitTile/newTab直後にこれを呼び、pending中の全タブへ
 * ダミーのcols/rowsを送ってPTY起動（createSession呼び出し）を確定させる
 */
function resolvePending(ws: Board, cols = 80, rows = 24): void {
  for (const leaf of listLeaves(ws.getLayout())) {
    for (const tabId of leaf.tabIds) {
      ws.handleResize(tabId, cols, rows, 8, 18);
    }
  }
}

interface FakeSessionRecord {
  opts: TerminalSessionOptions;
  disposed: boolean;
  /** setMaxScrollbackで後から差し替えられた値。未呼び出しならnull */
  appliedMaxScrollback: number | null;
  /** setCallbacksで差し替わった最新のコールバック。テストからtriggerExit/triggerPwdChangedで発火する */
  callbacks: TerminalSessionCallbacks;
  /** showNoticeで画面へ書かれた文字列 */
  notices: string[];
  /** writeでPTYへ送られた入力 */
  writes: string[];
}

function createFakeSessionFactory() {
  const created: FakeSessionRecord[] = [];
  const factory = (opts: TerminalSessionOptions): TerminalSession => {
    const record: FakeSessionRecord = {
      opts,
      disposed: false,
      appliedMaxScrollback: null,
      notices: [],
      writes: [],
      callbacks: {
        onOutput: opts.onOutput,
        onExit: opts.onExit,
        onPwdChanged: opts.onPwdChanged,
        onBell: opts.onBell,
      },
    };
    created.push(record);
    return {
      write: (data: string | Uint8Array) => {
        record.writes.push(String(data));
      },
      runCommandWhenReady: () => {},
      paste: () => {},
      mouseEvent: () => {},
      resize: () => false,
      setCellSize: () => {},
      setMaxScrollback: (lines: number) => {
        record.appliedMaxScrollback = lines;
      },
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
      showNotice: (text: string) => {
        record.notices.push(text);
      },
      setCallbacks: (next) => {
        record.callbacks = next;
      },
      jumpPrompt: () => false,
      isCopyMode: () => false,
      enterCopyMode: () => {},
      exitCopyMode: () => {},
      handleCopyModeKey: () => false,
      dispose: () => {
        record.disposed = true;
      },
    };
  };
  return { created, factory };
}

function baseOpts(
  overrides: Partial<BoardOptions> & { createSession: BoardOptions["createSession"] },
): BoardOptions {
  return {
    initialCols: 80,
    initialRows: 24,
    genTileId: idGen("tile"),
    genTabId: idGen("tab"),
    onDirty: () => {},
    onAllTabsClosed: () => {},
    ...overrides,
  };
}

describe("initialTree（永続化からの復元）", () => {
  test("既存の木構造を渡すと、全leafの全tabId分セッションが起動する", () => {
    const { created, factory } = createFakeSessionFactory();
    const initialTree: TileNode = {
      kind: "split",
      id: "tile-restored-0",
      direction: "row",
      ratio: 0.4,
      first: {
        kind: "leaf",
        id: "tile-restored-1",
        tabIds: ["tab-restored-1"],
        activeTabId: "tab-restored-1",
      },
      second: {
        kind: "leaf",
        id: "tile-restored-2",
        tabIds: ["tab-restored-2", "tab-restored-3"],
        activeTabId: "tab-restored-3",
      },
    };
    const ws = createBoard(baseOpts({ createSession: factory, initialTree }));
    resolvePending(ws);

    expect(ws.getLayout()).toEqual(initialTree);
    expect(created.length).toBe(3);
    expect(ws.hasTab("tab-restored-1")).toBe(true);
    expect(ws.hasTab("tab-restored-2")).toBe(true);
    expect(ws.hasTab("tab-restored-3")).toBe(true);
  });

  test("focusedTileIdは最初のleafになる", () => {
    const { factory } = createFakeSessionFactory();
    const initialTree: TileNode = {
      kind: "split",
      id: "tile-restored-0",
      direction: "row",
      ratio: 0.5,
      first: {
        kind: "leaf",
        id: "tile-restored-1",
        tabIds: ["tab-restored-1"],
        activeTabId: "tab-restored-1",
      },
      second: {
        kind: "leaf",
        id: "tile-restored-2",
        tabIds: ["tab-restored-2"],
        activeTabId: "tab-restored-2",
      },
    };
    const ws = createBoard(baseOpts({ createSession: factory, initialTree }));
    expect(ws.snapshot().focusedTileId).toBe("tile-restored-1");
  });
});

describe("restoredMeta（永続化からのメタ情報復元）", () => {
  const initialTree: TileNode = {
    kind: "split",
    id: "tile-restored-0",
    direction: "row",
    ratio: 0.4,
    first: {
      kind: "leaf",
      id: "tile-restored-1",
      tabIds: ["tab-restored-1"],
      activeTabId: "tab-restored-1",
    },
    second: {
      kind: "leaf",
      id: "tile-restored-2",
      tabIds: ["tab-restored-2"],
      activeTabId: "tab-restored-2",
    },
  };

  test("terminalタブのshell/name/vars（cwd以外）がspawnされたセッションとws側の状態へ反映される", () => {
    const { created, factory } = createFakeSessionFactory();
    const tabMeta = new Map<string, PersistedTab>([
      [
        "tab-restored-1",
        { kind: "terminal", shell: "wsl.exe -d NixOS", name: "work", vars: { branch: "dev" } },
      ],
    ]);
    const restoredMeta: RestoredTreeMeta = { tabMeta, tileNames: new Map(), focusedTileId: null };
    const ws = createBoard(baseOpts({ createSession: factory, initialTree, restoredMeta }));
    resolvePending(ws);

    expect(created[0]?.opts.shell).toBe("wsl.exe -d NixOS");
    expect(ws.listTabNames()).toEqual({ "tab-restored-1": "work" });
    expect(ws.getTabVar("tab-restored-1", "branch")).toEqual({ found: true, value: "dev" });
  });

  test("エージェント状態のvarsは復元されない（プロセスが居ないタブに前回の状態が残らない）", () => {
    const { factory } = createFakeSessionFactory();
    const tabMeta = new Map<string, PersistedTab>([
      [
        "tab-restored-1",
        {
          kind: "terminal",
          vars: {
            agent: "claude-code",
            agent_status: "blocked",
            agent_status_text: "確認が必要です",
            branch: "dev",
          },
        },
      ],
      [
        "tab-restored-2",
        { kind: "browser", url: "https://example.com", vars: { agent: "claude-code" } },
      ],
    ]);
    const restoredMeta: RestoredTreeMeta = { tabMeta, tileNames: new Map(), focusedTileId: null };
    const ws = createBoard(baseOpts({ createSession: factory, initialTree, restoredMeta }));
    resolvePending(ws);

    expect(ws.listTabVars("tab-restored-1")).toEqual({ branch: "dev" });
    expect(ws.listTabVars("tab-restored-2")).toEqual({});
  });

  test("vars.cwdがあればresolveActualCwd適用後の値がspawnSessionのcwdに渡る", () => {
    const { created, factory } = createFakeSessionFactory();
    const tabMeta = new Map<string, PersistedTab>([
      ["tab-restored-1", { kind: "terminal", vars: { cwd: "/home/eetann/project" } }],
    ]);
    const restoredMeta: RestoredTreeMeta = { tabMeta, tileNames: new Map(), focusedTileId: null };
    const ws = createBoard(baseOpts({ createSession: factory, initialTree, restoredMeta }));
    resolvePending(ws);

    expect(created[0]?.opts.cwd).toBe("/home/eetann/project");
  });

  test("vars.cwdが無ければgetDefaultCwd()にフォールバックする", () => {
    const { created, factory } = createFakeSessionFactory();
    const tabMeta = new Map<string, PersistedTab>([["tab-restored-1", { kind: "terminal" }]]);
    const restoredMeta: RestoredTreeMeta = { tabMeta, tileNames: new Map(), focusedTileId: null };
    const ws = createBoard(
      baseOpts({
        createSession: factory,
        initialTree,
        restoredMeta,
        getDefaultCwd: () => "/home/eetann",
      }),
    );
    resolvePending(ws);

    expect(created[0]?.opts.cwd).toBe("/home/eetann");
  });

  test("browserタブはPTYセッションを増やさず、hasBrowserTab/snapshotへ反映される", () => {
    const { created, factory } = createFakeSessionFactory();
    const tabMeta = new Map<string, PersistedTab>([
      ["tab-restored-2", { kind: "browser", url: "https://example.com" }],
    ]);
    const restoredMeta: RestoredTreeMeta = { tabMeta, tileNames: new Map(), focusedTileId: null };
    const ws = createBoard(baseOpts({ createSession: factory, initialTree, restoredMeta }));
    resolvePending(ws);

    expect(created.length).toBe(1); // tab-restored-1のみ（terminal、メタ情報なし）
    expect(ws.hasBrowserTab("tab-restored-2")).toBe(true);
    expect(ws.snapshot().tabs["tab-restored-2"]).toEqual({
      kind: "browser",
      url: "https://example.com",
    });
  });

  test("タイル名がws.listTileNames()へ反映される", () => {
    const { factory } = createFakeSessionFactory();
    const tileNames = new Map([["tile-restored-2", "browser-pane"]]);
    const restoredMeta: RestoredTreeMeta = { tabMeta: new Map(), tileNames, focusedTileId: null };
    const ws = createBoard(baseOpts({ createSession: factory, initialTree, restoredMeta }));

    expect(ws.listTileNames()).toEqual({ "tile-restored-2": "browser-pane" });
  });

  test("focusedTileIdが木に存在するleafを指す場合、そのleafがフォーカスされる", () => {
    const { factory } = createFakeSessionFactory();
    const restoredMeta: RestoredTreeMeta = {
      tabMeta: new Map(),
      tileNames: new Map(),
      focusedTileId: "tile-restored-2",
    };
    const ws = createBoard(baseOpts({ createSession: factory, initialTree, restoredMeta }));

    expect(ws.snapshot().focusedTileId).toBe("tile-restored-2");
  });

  test("focusedTileIdが木に存在しない場合は先頭leafにフォールバックする", () => {
    const { factory } = createFakeSessionFactory();
    const restoredMeta: RestoredTreeMeta = {
      tabMeta: new Map(),
      tileNames: new Map(),
      focusedTileId: "not-found",
    };
    const ws = createBoard(baseOpts({ createSession: factory, initialTree, restoredMeta }));

    expect(ws.snapshot().focusedTileId).toBe("tile-restored-1");
  });
});

describe("NIWATERM_TAB_ID環境変数の注入", () => {
  function expectedEnv(tabId: string) {
    return { NIWATERM_TAB_ID: tabId };
  }

  test("初期タブのセッションには自身のtabIdがNIWATERM_TAB_IDとして渡る", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    resolvePending(ws);
    expect(created[0]?.opts.env).toEqual(expectedEnv(tabId));
  });

  test("splitTileで生成される新タブのセッションには新tabIdが渡る", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    const result = ws.splitTile(firstTileId, "vertical");
    expect(result).not.toBeNull();
    resolvePending(ws);
    expect(created[1]?.opts.env).toEqual(expectedEnv(result?.tabId as string));
  });

  test("newTabで既存タイルに追加されるセッションには新規タブ自身のtabIdが渡る（同一タイル内の既存タブとは異なる値）", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    const firstTabEnv = created[0]?.opts.env;
    const newTabId = ws.newTab(tileId) as string;
    resolvePending(ws);
    expect(created[1]?.opts.env).toEqual(expectedEnv(newTabId));
    expect(created[1]?.opts.env).not.toEqual(firstTabEnv);
  });
});

describe("getDefaultShellによるシェル指定", () => {
  test("getDefaultShell省略時はshellがundefinedのまま渡る（pty.ts側のOS標準にフォールバック）", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    expect(created[0]?.opts.shell).toBeUndefined();
  });

  test("getDefaultShellが返す値が初期タブのセッションへshellとして渡る", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(
      baseOpts({ createSession: factory, getDefaultShell: () => "/bin/bash" }),
    );
    resolvePending(ws);
    expect(created[0]?.opts.shell).toBe("/bin/bash");
  });

  test("splitTile/newTabで生成されるセッションにもgetDefaultShellの値が渡る", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(
      baseOpts({ createSession: factory, getDefaultShell: () => "/bin/bash" }),
    );
    resolvePending(ws);
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    ws.newTab(tileId);
    resolvePending(ws);
    expect(created[1]?.opts.shell).toBe("/bin/bash");
  });

  test("getDefaultShellは呼び出し毎に評価される（ホットリロードで変わった値が新規タブへ反映される）", () => {
    const { created, factory } = createFakeSessionFactory();
    let current = "/bin/bash";
    const ws = createBoard(baseOpts({ createSession: factory, getDefaultShell: () => current }));
    resolvePending(ws);
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    current = "/bin/fish";
    ws.newTab(tileId);
    resolvePending(ws);
    expect(created[0]?.opts.shell).toBe("/bin/bash");
    expect(created[1]?.opts.shell).toBe("/bin/fish");
  });
});

describe("getMaxScrollbackによるスクロールバック行数の指定", () => {
  test("getMaxScrollback省略時はmaxScrollbackがundefinedのまま渡る（terminal-session側の既定値にフォールバック）", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    expect(created[0]?.opts.maxScrollback).toBeUndefined();
  });

  test("getMaxScrollbackは呼び出し毎に評価される（ホットリロードで変わった値が新規タブへ反映される）", () => {
    const { created, factory } = createFakeSessionFactory();
    let current = 10_000;
    const ws = createBoard(baseOpts({ createSession: factory, getMaxScrollback: () => current }));
    resolvePending(ws);
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    current = 50_000;
    ws.newTab(tileId);
    resolvePending(ws);
    expect(created[0]?.opts.maxScrollback).toBe(10_000);
    expect(created[1]?.opts.maxScrollback).toBe(50_000);
  });

  test("applyMaxScrollbackは起動済みの全タブへ新しい値を配る", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    ws.newTab(tileId);
    resolvePending(ws);
    ws.applyMaxScrollback(50_000);
    expect(created.map((r) => r.appliedMaxScrollback)).toEqual([50_000, 50_000]);
  });
});
describe("getDefaultCwdによる新規Boardのcwd指定", () => {
  test("getDefaultCwd省略時はcwdがundefinedのまま渡る（pty.ts側のOS標準ホームディレクトリにフォールバック）", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    expect(created[0]?.opts.cwd).toBeUndefined();
  });

  test("getDefaultCwdが返す値が初期タブのセッションへcwdとして渡る", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(
      baseOpts({ createSession: factory, getDefaultCwd: () => "/home/eetann/projects" }),
    );
    resolvePending(ws);
    expect(created[0]?.opts.cwd).toBe("/home/eetann/projects");
  });

  test("initialCwdを明示指定した場合はgetDefaultCwdより優先される", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(
      baseOpts({
        createSession: factory,
        initialCwd: "/explicit/cwd",
        getDefaultCwd: () => "/home/eetann/projects",
      }),
    );
    resolvePending(ws);
    expect(created[0]?.opts.cwd).toBe("/explicit/cwd");
  });

  test("splitTile/newTabで生成されるセッションにはgetDefaultCwdの値は渡らない（前のタブのcwdを継承する既存挙動を優先）", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(
      baseOpts({ createSession: factory, getDefaultCwd: () => "/home/eetann/projects" }),
    );
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    ws.newTab(tileId);
    expect(created[1]?.opts.cwd).toBeUndefined();
  });
});

describe("getNewTabCwdによる新規タブのcwd指定", () => {
  test("newTabのcwdがgetNewTabCwdの値になる（OSC7報告済みのcwdの引き継ぎより優先）", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(
      baseOpts({ createSession: factory, getNewTabCwd: () => "/repo/work/feature" }),
    );
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    const firstTabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    resolvePending(ws);
    ws.setTabVar(firstTabId, "cwd", "/tmp/reported");

    ws.newTab(tileId);
    resolvePending(ws);

    expect(created[1]?.opts.cwd).toBe("/repo/work/feature");
  });

  test("splitTileのcwdもgetNewTabCwdの値になる", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(
      baseOpts({ createSession: factory, getNewTabCwd: () => "/repo/work/feature" }),
    );
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    ws.splitTile(tileId, "vertical");
    resolvePending(ws);

    expect(created[1]?.opts.cwd).toBe("/repo/work/feature");
  });

  test("明示的に渡したcwdはgetNewTabCwdより優先される", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(
      baseOpts({ createSession: factory, getNewTabCwd: () => "/repo/work/feature" }),
    );
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    resolvePending(ws);

    ws.newTab(tileId, undefined, "/explicit");
    resolvePending(ws);

    expect(created[1]?.opts.cwd).toBe("/explicit");
  });

  test("getNewTabCwdがundefinedを返せば従来どおりOSC7報告済みのcwdを引き継ぐ", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory, getNewTabCwd: () => undefined }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    const firstTabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    resolvePending(ws);
    ws.setTabVar(firstTabId, "cwd", "/tmp/reported");

    ws.newTab(tileId);
    resolvePending(ws);

    expect(created[1]?.opts.cwd).toBe("/tmp/reported");
  });
});

describe("splitTile", () => {
  test("対象タイルを分割し、新規tileId/tabIdを返す", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    const result = ws.splitTile(firstTileId, "vertical");
    expect(result).not.toBeNull();
    resolvePending(ws);
    const splitTree = ws.snapshot().layout;
    expect(splitTree.kind).toBe("split");
    const secondLeaf = (splitTree as typeof splitTree & { kind: "split" }).second as TileLeaf;
    expect(result?.tileId).toBe(secondLeaf.id);
    expect(result?.tabId).toBe(secondLeaf.activeTabId);
    expect(created.length).toBe(2);
  });

  test("存在しないtileIdはnullを返し、木構造は変わらない", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const before = ws.snapshot().layout as TileLeaf;
    const result = ws.splitTile("not-found", "vertical");
    expect(result).toBeNull();
    expect(ws.snapshot().layout).toEqual(before);
  });

  test("ratioを渡すとその比率でsplitされる。省略時は0.5", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    ws.splitTile(firstTileId, "vertical", 0.7);
    const splitTree = ws.snapshot().layout as TileNode & { kind: "split" };
    expect(splitTree.ratio).toBe(0.7);

    const { factory: factory2 } = createFakeSessionFactory();
    const ws2 = createBoard(baseOpts({ createSession: factory2 }));
    const secondTileId = (ws2.snapshot().layout as TileLeaf).id;
    ws2.splitTile(secondTileId, "vertical");
    const splitTree2 = ws2.snapshot().layout as TileNode & { kind: "split" };
    expect(splitTree2.ratio).toBe(0.5);
  });
});

describe("newTab", () => {
  test("対象タイルにタブを追加し、新規セッションが起動して active になる。戻り値は新規tabId", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const before = ws.snapshot().layout as TileLeaf;
    const result = ws.newTab(before.id);
    resolvePending(ws);
    const after = ws.snapshot().layout as TileLeaf;
    expect(after.tabIds.length).toBe(2);
    expect(after.activeTabId).toBe(after.tabIds[1]);
    expect(result).toBe(after.activeTabId);
    expect(created.length).toBe(2);
    expect(Object.keys(ws.snapshot().tabs).length).toBe(2);
  });

  test("存在しないtileIdはnullを返し、無視される", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const before = ws.snapshot().layout as TileLeaf;
    const result = ws.newTab("not-found");
    expect(result).toBeNull();
    expect(ws.snapshot().layout).toEqual(before);
  });

  test("shellOverrideを渡すとgetDefaultShellより優先してそのタブのセッションへ渡る", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(
      baseOpts({ createSession: factory, getDefaultShell: () => "/bin/bash" }),
    );
    resolvePending(ws);
    const before = ws.snapshot().layout as TileLeaf;
    ws.newTab(before.id, "wsl.exe -d Ubuntu");
    resolvePending(ws);
    expect(created[1]?.opts.shell).toBe("wsl.exe -d Ubuntu");
    // 初期タブはgetDefaultShellのまま（shellOverrideは今回のnewTab呼び出しのみに効く）
    expect(created[0]?.opts.shell).toBe("/bin/bash");
  });

  test("cwdを渡すとそのタブのセッションへ渡る。初期タブはcwd未指定のまま", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const before = ws.snapshot().layout as TileLeaf;
    ws.newTab(before.id, undefined, "/tmp/project");
    resolvePending(ws);
    expect(created[1]?.opts.cwd).toBe("/tmp/project");
    expect(created[0]?.opts.cwd).toBeUndefined();
  });

  test("タイルのサイズが未確定（PTY起動保留中）なら新規タブの起動も保留し、resize到達後に実測サイズで起動する", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    // resolvePendingを呼んでいないので初期タブはまだPTY起動保留中
    const before = ws.snapshot().layout as TileLeaf;
    const newTabId = ws.newTab(before.id) as string;

    // initialCols/initialRowsの固定値で先走って起動しない
    expect(created.length).toBe(0);

    ws.handleResize(newTabId, 120, 40, 8, 18);
    expect(created.length).toBe(1);
    expect(created[0]?.opts.cols).toBe(120);
    expect(created[0]?.opts.rows).toBe(40);
  });
});

describe("resizeTileInDirection", () => {
  test("first側のleafをrightへ拡大すると祖先splitのratioが増える", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    ws.splitTile(firstTileId, "vertical"); // vertical=row split, ratio 0.5
    const ok = ws.resizeTileInDirection(firstTileId, "right", 0.1);
    expect(ok).toBe(true);
    const tree = ws.snapshot().layout as TileNode & { kind: "split" };
    expect(tree.ratio).toBeCloseTo(0.6);
  });

  test("軸が一致する祖先splitが無い場合はfalseで木構造は変わらない", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    ws.splitTile(firstTileId, "vertical"); // rowのみ存在、column方向のsplitは無い
    const before = ws.snapshot().layout;
    const ok = ws.resizeTileInDirection(firstTileId, "up", 0.1);
    expect(ok).toBe(false);
    expect(ws.snapshot().layout).toEqual(before);
  });

  test("存在しないtileIdはfalse", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    expect(ws.resizeTileInDirection("not-found", "right", 0.1)).toBe(false);
  });
});

describe("respawnTab", () => {
  test("既存セッションをdisposeし、同じtabId・タイル位置で新しいセッションを起動する", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const before = ws.snapshot().layout as TileLeaf;
    const tabId = before.activeTabId;
    const ok = ws.respawnTab(tabId);
    expect(ok).toBe(true);
    expect(created[0]?.disposed).toBe(true);
    expect(created.length).toBe(2);
    const after = ws.snapshot().layout as TileLeaf;
    expect(after.activeTabId).toBe(tabId);
    expect(after.tabIds).toEqual([tabId]);
  });

  test("shellOverride/cwd/commandを渡すと新しいセッションへ反映される", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    ws.respawnTab(tabId, "wsl.exe -d Ubuntu", "/tmp/project", "lazygit");
    expect(created[1]?.opts.shell).toBe("wsl.exe -d Ubuntu");
    expect(created[1]?.opts.cwd).toBe("/tmp/project");
    expect(created[1]?.opts.command).toBe("lazygit");
  });

  test("cwd省略時はOSC7報告済みの直前のcwdを引き継ぐ", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    created[0]?.opts.onPwdChanged?.("/tmp/reported");
    ws.respawnTab(tabId);
    expect(created[1]?.opts.cwd).toBe("/tmp/reported");
  });

  test("存在しないtabIdはfalse", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    expect(ws.respawnTab("not-found")).toBe(false);
  });

  test("ブラウザタブはfalse（respawn対象外）", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    const browserTabId = ws.newBrowserTab(tileId, "https://example.com");
    expect(ws.respawnTab(browserTabId as string)).toBe(false);
  });

  test("PTY起動待ち（split直後等）のタブへのrespawnはtrueを返し、resize到達時に指定commandで起動する", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    const split = ws.splitTile(tileId, "vertical");
    expect(split).not.toBeNull();
    const newTabId = split?.tabId as TabId;

    // niwa.tile.split直後は起動保留中のため、まだセッションは作られていない
    expect(created.some((s) => s.opts.command === "lazygit")).toBe(false);

    const ok = ws.respawnTab(newTabId, undefined, undefined, "lazygit");
    expect(ok).toBe(true);
    // resize到達前はまだ起動しない
    expect(created.some((s) => s.opts.command === "lazygit")).toBe(false);

    ws.handleResize(newTabId, 80, 24, 8, 18);
    const spawned = created.find((s) => s.opts.command === "lazygit");
    expect(spawned).toBeDefined();
  });
});

describe("OSC7（onPwdChanged）によるcwd自動反映", () => {
  test("onPwdChangedが呼ばれるとtabVarsの'cwd'へ反映される", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    created[0]?.opts.onPwdChanged?.("/home/user/project");
    expect(ws.getTabVar(tabId, "cwd")).toEqual({ found: true, value: "/home/user/project" });
  });

  test("newTabでcwd省略時、対象タイルのアクティブタブが報告済みのcwdをデフォルトとして使う", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    created[0]?.opts.onPwdChanged?.("/home/user/project");
    ws.newTab(tileId);
    resolvePending(ws);
    expect(created[1]?.opts.cwd).toBe("/home/user/project");
  });

  test("newTabでcwdを明示指定した場合は報告済みのcwdより優先する", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    created[0]?.opts.onPwdChanged?.("/home/user/project");
    ws.newTab(tileId, undefined, "/explicit/dir");
    resolvePending(ws);
    expect(created[1]?.opts.cwd).toBe("/explicit/dir");
  });

  test("splitTileでもcwd省略時、分割元タイルのアクティブタブが報告済みのcwdをデフォルトとして使う", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    created[0]?.opts.onPwdChanged?.("/home/user/project");
    ws.splitTile(tileId, "vertical");
    resolvePending(ws);
    expect(created[1]?.opts.cwd).toBe("/home/user/project");
  });

  test("報告が無いタブを対象にnewTab/splitTileしてもcwdはundefinedのまま", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    ws.newTab(tileId);
    expect(created[1]?.opts.cwd).toBeUndefined();
  });
});

describe("newBrowserTab", () => {
  test("対象タイルにタブを追加するが、PTYセッションは増やさない。snapshotはkind:browserを返す", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const before = ws.snapshot().layout as TileLeaf;
    const result = ws.newBrowserTab(before.id, "https://example.com");
    const after = ws.snapshot().layout as TileLeaf;
    expect(after.tabIds.length).toBe(2);
    expect(after.activeTabId).toBe(after.tabIds[1]);
    expect(result).toBe(after.activeTabId);
    expect(created.length).toBe(1); // PTYセッションは増えない
    expect(ws.snapshot().tabs[after.activeTabId]).toEqual({
      kind: "browser",
      url: "https://example.com",
    });
  });

  test("hasTabはfalseのまま（PTYセッションを持たないため）", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const before = ws.snapshot().layout as TileLeaf;
    const result = ws.newBrowserTab(before.id, "https://example.com") as string;
    expect(ws.hasTab(result)).toBe(false);
  });

  test("closeTabで閉じるとtabsから消える", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    const tabId = ws.newBrowserTab(tileId, "https://example.com") as string;
    const result = ws.closeTab(tileId, tabId);
    expect(result).toBe(true);
    expect(ws.snapshot().tabs[tabId]).toBeUndefined();
  });

  test("存在しないtileIdはnullを返し、無視される", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const before = ws.snapshot().layout as TileLeaf;
    const result = ws.newBrowserTab("not-found", "https://example.com");
    expect(result).toBeNull();
    expect(ws.snapshot().layout).toEqual(before);
  });
});

describe("setBrowserTabUrl", () => {
  test("存在するbrowserタブのurlを更新し、onDirtyを呼ぶ", () => {
    const { factory } = createFakeSessionFactory();
    let dirtyCount = 0;
    const ws = createBoard(baseOpts({ createSession: factory, onDirty: () => dirtyCount++ }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    const tabId = ws.newBrowserTab(tileId, "https://example.com") as string;
    dirtyCount = 0;

    const result = ws.setBrowserTabUrl(tabId, "https://example.com/next");

    expect(result).toBe(true);
    expect(ws.snapshot().tabs[tabId]).toEqual({
      kind: "browser",
      url: "https://example.com/next",
    });
    expect(dirtyCount).toBe(1);
  });

  test("同じurlならtrueを返すがonDirtyは呼ばない", () => {
    const { factory } = createFakeSessionFactory();
    let dirtyCount = 0;
    const ws = createBoard(baseOpts({ createSession: factory, onDirty: () => dirtyCount++ }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    const tabId = ws.newBrowserTab(tileId, "https://example.com") as string;
    dirtyCount = 0;

    expect(ws.setBrowserTabUrl(tabId, "https://example.com")).toBe(true);
    expect(dirtyCount).toBe(0);
  });

  test("存在しないtabIdはfalseを返し、onDirtyを呼ばない", () => {
    const { factory } = createFakeSessionFactory();
    let dirtyCount = 0;
    const ws = createBoard(baseOpts({ createSession: factory, onDirty: () => dirtyCount++ }));
    dirtyCount = 0;

    expect(ws.setBrowserTabUrl("not-found", "https://example.com")).toBe(false);
    expect(dirtyCount).toBe(0);
  });

  test("terminalタブのtabIdを渡してもfalseを返す", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;

    expect(ws.setBrowserTabUrl(tabId, "https://example.com")).toBe(false);
  });
});

describe("switchTab", () => {
  test("tabIdsに存在するタブへactiveTabIdが切り替わり、trueを返す", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    ws.newTab(tileId);
    const firstTabId = (ws.snapshot().layout as TileLeaf).tabIds[0];
    const result = ws.switchTab(tileId, firstTabId);
    expect(result).toBe(true);
    expect((ws.snapshot().layout as TileLeaf).activeTabId).toBe(firstTabId);
  });

  test("存在しないtabIdはfalseを返し、無視される", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const before = ws.snapshot().layout as TileLeaf;
    const result = ws.switchTab(before.id, "not-a-tab");
    expect(result).toBe(false);
    expect((ws.snapshot().layout as TileLeaf).activeTabId).toBe(before.activeTabId);
  });
});

describe("cycleTab", () => {
  test("delta方向の隣のタブへ切り替わり、端では反対側へ回り込む", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    ws.newTab(tileId);
    ws.newTab(tileId);
    const tabIds = (ws.snapshot().layout as TileLeaf).tabIds;
    expect((ws.snapshot().layout as TileLeaf).activeTabId).toBe(tabIds[2]);

    expect(ws.cycleTab(tileId, 1)).toBe(true);
    expect((ws.snapshot().layout as TileLeaf).activeTabId).toBe(tabIds[0]);

    expect(ws.cycleTab(tileId, -1)).toBe(true);
    expect((ws.snapshot().layout as TileLeaf).activeTabId).toBe(tabIds[2]);
  });

  test("タブが1枚だけのタイルはfalseを返し、何も起きない", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const before = ws.snapshot().layout as TileLeaf;

    expect(ws.cycleTab(before.id, 1)).toBe(false);
    expect((ws.snapshot().layout as TileLeaf).activeTabId).toBe(before.activeTabId);
  });

  test("存在しないtileIdはfalseを返す", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));

    expect(ws.cycleTab("not-a-tile", 1)).toBe(false);
  });
});

describe("moveTab", () => {
  test("タブを別タイルへ移動すると、移動先のactiveTabIdになりtrueを返す", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    const movingTabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    const split = ws.splitTile(firstTileId, "vertical") as { tileId: string };

    const result = ws.moveTab(firstTileId, movingTabId, split.tileId);

    expect(result).toBe(true);
    const after = ws.snapshot().layout;
    expect(after.kind).toBe("leaf");
    expect((after as TileLeaf).id).toBe(split.tileId);
    expect((after as TileLeaf).tabIds).toContain(movingTabId);
    expect((after as TileLeaf).activeTabId).toBe(movingTabId);
  });

  test("移動元がタイル最後の1タブだった場合、tileごと畳まれ、そのtile名は破棄される", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    const movingTabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    const split = ws.splitTile(firstTileId, "vertical") as { tileId: string };
    ws.setTileName(firstTileId, "元タイル");

    const result = ws.moveTab(firstTileId, movingTabId, split.tileId);

    expect(result).toBe(true);
    const after = ws.snapshot().layout;
    expect(after.kind).toBe("leaf");
    expect(ws.snapshot().tileNames[firstTileId]).toBeUndefined();
  });

  test("移動先タイルへフォーカスが移る", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    ws.newTab(firstTileId);
    const [firstTabId] = (ws.snapshot().layout as TileLeaf).tabIds;
    const split = ws.splitTile(firstTileId, "vertical") as { tileId: string };
    // splitTile直後は新タイル側にフォーカスが移るため、一旦移動元へ戻してから検証する
    ws.focusTile(firstTileId);

    ws.moveTab(firstTileId, firstTabId, split.tileId);

    expect(ws.snapshot().focusedTileId).toBe(split.tileId);
  });

  test("存在しないtabIdはfalseを返し、木は変化しない", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    const split = ws.splitTile(firstTileId, "vertical") as { tileId: string };
    const before = ws.snapshot().layout;

    const result = ws.moveTab(firstTileId, "not-a-tab", split.tileId);

    expect(result).toBe(false);
    expect(ws.snapshot().layout).toEqual(before);
  });

  test("移動先が存在しないtileIdの場合はfalseを返す", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const leaf = ws.snapshot().layout as TileLeaf;

    const result = ws.moveTab(leaf.id, leaf.activeTabId, "not-found");

    expect(result).toBe(false);
  });

  test("移動元と移動先が同一の場合はfalseを返す", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const leaf = ws.snapshot().layout as TileLeaf;

    const result = ws.moveTab(leaf.id, leaf.activeTabId, leaf.id);

    expect(result).toBe(false);
  });
});

describe("moveTabToSplit", () => {
  test("別タイルの端へ移すと、そのタイルを分割した新タイルへタブが移りフォーカスも移る", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    ws.newTab(firstTileId);
    const [movingTabId] = (ws.snapshot().layout as TileLeaf).tabIds;
    const split = ws.splitTile(firstTileId, "vertical") as { tileId: string };
    const sessionCountBefore = created.length;

    const result = ws.moveTabToSplit(firstTileId, movingTabId, split.tileId, "horizontal", "after");

    expect(result).toBe(true);
    const layout = ws.snapshot().layout as TileSplit;
    const newSplit = layout.second as TileSplit;
    expect(newSplit.kind).toBe("split");
    expect(newSplit.direction).toBe("column");
    expect((newSplit.first as TileLeaf).id).toBe(split.tileId);
    const newTile = newSplit.second as TileLeaf;
    expect(newTile.tabIds).toEqual([movingTabId]);
    expect(ws.snapshot().focusedTileId).toBe(newTile.id);
    // 移動したのは既存タブなので、PTYセッションは新しく起動しない
    expect(created.length).toBe(sessionCountBefore);
  });

  test("placement=beforeでは新しいタイルが分割の手前側（first）に入る", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    ws.newTab(firstTileId);
    const [movingTabId] = (ws.snapshot().layout as TileLeaf).tabIds;
    const split = ws.splitTile(firstTileId, "vertical") as { tileId: string };

    ws.moveTabToSplit(firstTileId, movingTabId, split.tileId, "vertical", "before");

    const newSplit = (ws.snapshot().layout as TileSplit).second as TileSplit;
    expect(newSplit.direction).toBe("row");
    expect((newSplit.first as TileLeaf).tabIds).toEqual([movingTabId]);
    expect((newSplit.second as TileLeaf).id).toBe(split.tileId);
  });

  test("複数タブのタイルは自分自身の端へ移すとタブを引き剥がして分割する", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    const movingTabId = ws.newTab(tileId) as string;
    const [stayingTabId] = (ws.snapshot().layout as TileLeaf).tabIds;

    const result = ws.moveTabToSplit(tileId, movingTabId, tileId, "vertical", "after");

    expect(result).toBe(true);
    const layout = ws.snapshot().layout as TileSplit;
    expect((layout.first as TileLeaf).tabIds).toEqual([stayingTabId]);
    expect((layout.second as TileLeaf).tabIds).toEqual([movingTabId]);
  });

  test("1タブだけのタイルを自分自身へ移した場合はfalseを返し、木は変化しない", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const leaf = ws.snapshot().layout as TileLeaf;
    const before = ws.snapshot().layout;

    const result = ws.moveTabToSplit(leaf.id, leaf.activeTabId, leaf.id, "vertical", "after");

    expect(result).toBe(false);
    expect(ws.snapshot().layout).toEqual(before);
  });

  test("移動元がタイル最後の1タブだった場合、そのタイルは畳まれタイル名も破棄される", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    const movingTabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    const split = ws.splitTile(firstTileId, "vertical") as { tileId: string };
    ws.setTileName(firstTileId, "元タイル");

    const result = ws.moveTabToSplit(firstTileId, movingTabId, split.tileId, "vertical", "after");

    expect(result).toBe(true);
    expect(ws.snapshot().tileNames[firstTileId]).toBeUndefined();
  });

  test("分割対象がズーム中だった場合はズームを解除する", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    ws.newTab(firstTileId);
    const [movingTabId] = (ws.snapshot().layout as TileLeaf).tabIds;
    const split = ws.splitTile(firstTileId, "vertical") as { tileId: string };
    ws.toggleZoomTile(split.tileId);

    ws.moveTabToSplit(firstTileId, movingTabId, split.tileId, "vertical", "after");

    expect(ws.snapshot().zoomedTileId).toBeNull();
  });

  test("存在しないtabId・tileIdはfalseを返す", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const leaf = ws.snapshot().layout as TileLeaf;
    const split = ws.splitTile(leaf.id, "vertical") as { tileId: string };

    expect(ws.moveTabToSplit(leaf.id, "not-a-tab", split.tileId, "vertical", "after")).toBe(false);
    expect(ws.moveTabToSplit(leaf.id, leaf.activeTabId, "not-found", "vertical", "after")).toBe(
      false,
    );
  });
});

describe("closeTab", () => {
  test("複数タブのうち1つを閉じるとそのセッションだけdisposeされ、タイルは残る。戻り値はtrue", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    ws.newTab(tileId);
    const leaf = ws.snapshot().layout as TileLeaf;
    const [firstTabId, secondTabId] = leaf.tabIds;
    const result = ws.closeTab(tileId, firstTabId);

    expect(result).toBe(true);
    const after = ws.snapshot().layout as TileLeaf;
    expect(after.tabIds).toEqual([secondTabId]);
    expect(created[0]?.disposed).toBe(true);
    expect(Object.keys(ws.snapshot().tabs)).toEqual([secondTabId]);
  });

  test("タイル内最後のタブを閉じると兄弟タイルが畳まれる", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    ws.splitTile(firstTileId, "vertical");
    const splitTree = ws.snapshot().layout;
    expect(splitTree.kind).toBe("split");
    const secondLeaf = (splitTree as typeof splitTree & { kind: "split" }).second as TileLeaf;

    ws.closeTab(secondLeaf.id, secondLeaf.activeTabId);

    const after = ws.snapshot().layout;
    expect(after.kind).toBe("leaf");
    expect((after as TileLeaf).id).toBe(firstTileId);
  });

  test("Board最後の1枚のタイルの最後のタブは閉じられない（誤操作防止）。戻り値はfalse", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const leaf = ws.snapshot().layout as TileLeaf;
    const result = ws.closeTab(leaf.id, leaf.activeTabId);
    expect(result).toBe(false);
    expect(ws.snapshot().layout).toEqual(leaf);
  });
});

describe("findTileIdForTab / hasBrowserTab", () => {
  test("findTileIdForTabはterminalタブ・browserタブいずれの所属tileIdも返す", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    const terminalTabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    const browserTabId = ws.newBrowserTab(tileId, "https://example.com") as string;

    expect(ws.findTileIdForTab(terminalTabId)).toBe(tileId);
    expect(ws.findTileIdForTab(browserTabId)).toBe(tileId);
  });

  test("findTileIdForTabは存在しないtabIdはnullを返す", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    expect(ws.findTileIdForTab("not-found")).toBeNull();
  });

  test("hasBrowserTabはbrowserタブのみtrue、terminalタブ・不存在はfalse", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    const terminalTabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    const browserTabId = ws.newBrowserTab(tileId, "https://example.com") as string;

    expect(ws.hasBrowserTab(browserTabId)).toBe(true);
    expect(ws.hasBrowserTab(terminalTabId)).toBe(false);
    expect(ws.hasBrowserTab("not-found")).toBe(false);
  });
});

describe("getTabText", () => {
  test("存在するtabIdはセッションのdumpTextの結果を返す", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    expect(ws.getTabText(tabId)).toBe("");
  });

  test("存在しないtabIdはnullを返す", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    expect(ws.getTabText("not-found")).toBeNull();
  });

  test("PTY起動待ちのタブは空文字を返す（not foundにしない）", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    expect(ws.getTabText(tabId)).toBe("");
  });
});

describe("PTY起動待ちのタブ", () => {
  test("listPendingSpawnTabIdsは実測サイズが届くまでのタブを返し、起動後は外す", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    expect(ws.listPendingSpawnTabIds()).toEqual([tabId]);

    resolvePending(ws);

    expect(ws.listPendingSpawnTabIds()).toEqual([]);
  });

  test("newTabは同じタイルの既存タブが起動済みでもサイズを流用せず、実測が届くまで保留する", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const tileId = (ws.snapshot().layout as TileLeaf).id;

    const newTabId = ws.newTab(tileId) as string;

    expect(created).toHaveLength(1);
    expect(ws.listPendingSpawnTabIds()).toEqual([newTabId]);
    ws.handleResize(newTabId, 100, 30, 8, 18);
    expect(created[1]?.opts.cols).toBe(100);
    expect(created[1]?.opts.rows).toBe(30);
  });

  test("起動前に届いた入力は捨てず、起動直後にPTYへ書く", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;

    ws.handleInput(tabId, "echo hi");
    ws.handleInput(tabId, "\r");
    expect(created).toHaveLength(0);

    resolvePending(ws);

    expect(created[0]?.writes).toEqual(["echo hi\r"]);
  });
});

describe("focusTile", () => {
  test("存在するtileIdへfocusedTileIdが切り替わり、trueを返す", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    ws.splitTile(firstTileId, "vertical");
    const result = ws.focusTile(firstTileId);
    expect(result).toBe(true);
    expect(ws.snapshot().focusedTileId).toBe(firstTileId);
  });

  test("存在しないtileIdはfalseを返し、focusedTileIdは変わらない", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const before = ws.snapshot().focusedTileId;
    const result = ws.focusTile("not-found");
    expect(result).toBe(false);
    expect(ws.snapshot().focusedTileId).toBe(before);
  });
});

describe("toggleZoomTile", () => {
  test("1回目でズームON、2回目でOFFに戻る。トグル後の状態を返す", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;

    expect(ws.toggleZoomTile(tileId)).toBe(true);
    expect(ws.snapshot().zoomedTileId).toBe(tileId);

    expect(ws.toggleZoomTile(tileId)).toBe(false);
    expect(ws.snapshot().zoomedTileId).toBeNull();
  });

  test("存在しないtileIdはnullを返し、zoomedTileIdは変わらない", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const result = ws.toggleZoomTile("not-found");
    expect(result).toBeNull();
    expect(ws.snapshot().zoomedTileId).toBeNull();
  });

  test("splitのidを渡すとnullを返す（leafのみズーム可能）", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    ws.splitTile(firstTileId, "vertical");
    const splitId = ws.snapshot().layout.id;
    const result = ws.toggleZoomTile(splitId);
    expect(result).toBeNull();
    expect(ws.snapshot().zoomedTileId).toBeNull();
  });

  test("ズーム中のtileを分割すると自動でズーム解除される（新規tileが隠れたままにならないよう）", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    ws.toggleZoomTile(tileId);
    expect(ws.snapshot().zoomedTileId).toBe(tileId);

    ws.splitTile(tileId, "vertical");
    expect(ws.snapshot().zoomedTileId).toBeNull();
  });

  test("ズーム中のtileを閉じると自動でズーム解除される", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    const split = ws.splitTile(firstTileId, "vertical");
    const secondTileId = split?.tileId as string;
    const secondTabId = split?.tabId as string;
    ws.toggleZoomTile(secondTileId);
    expect(ws.snapshot().zoomedTileId).toBe(secondTileId);

    ws.closeTab(secondTileId, secondTabId);
    expect(ws.snapshot().zoomedTileId).toBeNull();
  });

  test("別tileへfocusTileすると自動でズーム解除される。同じtileへの再フォーカスは維持される", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    const split = ws.splitTile(firstTileId, "vertical");
    const secondTileId = split?.tileId as string;
    ws.toggleZoomTile(firstTileId);

    ws.focusTile(firstTileId);
    expect(ws.snapshot().zoomedTileId).toBe(firstTileId);

    ws.focusTile(secondTileId);
    expect(ws.snapshot().zoomedTileId).toBeNull();
  });

  test("別tileへfocusDirectionすると自動でズーム解除される", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    ws.splitTile(firstTileId, "vertical"); // vertical=row split（左右に並ぶ）
    ws.focusTile(firstTileId);
    ws.toggleZoomTile(firstTileId);

    ws.focusDirection("right");
    expect(ws.snapshot().focusedTileId).not.toBe(firstTileId);
    expect(ws.snapshot().zoomedTileId).toBeNull();
  });

  describe("setTabAutoZoom（フォーカス中だけタイルをズームするタブ）", () => {
    function setupTwoTiles() {
      const { factory } = createFakeSessionFactory();
      const ws = createBoard(baseOpts({ createSession: factory }));
      const firstTileId = (ws.snapshot().layout as TileLeaf).id;
      const firstTabId = (ws.snapshot().layout as TileLeaf).activeTabId;
      const split = ws.splitTile(firstTileId, "vertical");
      const secondTileId = split?.tileId as string;
      return { ws, firstTileId, firstTabId, secondTileId };
    }

    test("フォーカス中のタブに付けるとその場でズームし、外すと解除する", () => {
      const { ws, firstTileId, firstTabId } = setupTwoTiles();
      ws.focusTile(firstTileId);

      expect(ws.setTabAutoZoom(firstTabId, true)).toBe(true);
      expect(ws.snapshot().zoomedTileId).toBe(firstTileId);
      expect(ws.snapshot().autoZoomTabIds).toEqual([firstTabId]);

      ws.setTabAutoZoom(firstTabId, false);
      expect(ws.snapshot().zoomedTileId).toBeNull();
      expect(ws.snapshot().autoZoomTabIds).toEqual([]);
    });

    test("別タイルへ移ると解除し、戻るとまたズームする", () => {
      const { ws, firstTileId, firstTabId, secondTileId } = setupTwoTiles();
      ws.setTabAutoZoom(firstTabId, true);
      expect(ws.snapshot().zoomedTileId).toBeNull();

      ws.focusTile(firstTileId);
      expect(ws.snapshot().zoomedTileId).toBe(firstTileId);

      ws.focusTile(secondTileId);
      expect(ws.snapshot().zoomedTileId).toBeNull();

      ws.focusDirection("left");
      expect(ws.snapshot().zoomedTileId).toBe(firstTileId);
    });

    test("同じタイル内で別タブへ切り替えると解除し、戻すとまたズームする", () => {
      const { ws, firstTileId, firstTabId } = setupTwoTiles();
      ws.focusTile(firstTileId);
      ws.setTabAutoZoom(firstTabId, true);
      const otherTabId = ws.newTab(firstTileId) as string;
      expect(ws.snapshot().zoomedTileId).toBeNull();

      ws.switchTab(firstTileId, firstTabId);
      expect(ws.snapshot().zoomedTileId).toBe(firstTileId);

      ws.switchTab(firstTileId, otherTabId);
      expect(ws.snapshot().zoomedTileId).toBeNull();
    });

    test("自動ズーム中に手動で解除したら、フォーカスが動くまで掛け直さない", () => {
      const { ws, firstTileId, firstTabId } = setupTwoTiles();
      ws.focusTile(firstTileId);
      ws.setTabAutoZoom(firstTabId, true);

      ws.toggleZoomTile(firstTileId);
      expect(ws.snapshot().zoomedTileId).toBeNull();
      ws.setTabName(firstTabId, "rrmap");
      expect(ws.snapshot().zoomedTileId).toBeNull();
    });

    test("手動で掛けたズームは、フラグ付きのタブから離れても解除しない", () => {
      const { ws, firstTileId, firstTabId } = setupTwoTiles();
      ws.focusTile(firstTileId);
      ws.setTabAutoZoom(firstTabId, true);
      // 手動で一度外して掛け直すと、自動ズームの管理から外れる
      ws.toggleZoomTile(firstTileId);
      ws.toggleZoomTile(firstTileId);
      expect(ws.snapshot().zoomedTileId).toBe(firstTileId);

      ws.newTab(firstTileId);
      expect(ws.snapshot().zoomedTileId).toBe(firstTileId);
    });

    test("存在しないtabIdはfalseを返す", () => {
      const { ws } = setupTwoTiles();
      expect(ws.setTabAutoZoom("not-found", true)).toBe(false);
    });

    test("永続化対象に含まれ、復元したタブへフォーカスしていれば起動時からズームする", () => {
      const { ws, firstTabId } = setupTwoTiles();
      ws.setTabAutoZoom(firstTabId, true);
      expect(ws.getPersistableTabs()[firstTabId]?.autoZoom).toBe(true);

      const { factory } = createFakeSessionFactory();
      const initialTree: TileNode = {
        kind: "leaf",
        id: "tile-restored-1",
        tabIds: ["tab-restored-1"],
        activeTabId: "tab-restored-1",
      };
      const restoredMeta: RestoredTreeMeta = {
        tabMeta: new Map<string, PersistedTab>([
          ["tab-restored-1", { kind: "browser", url: "http://localhost:3000", autoZoom: true }],
        ]),
        tileNames: new Map(),
        focusedTileId: null,
      };
      const restored = createBoard(baseOpts({ createSession: factory, initialTree, restoredMeta }));
      expect(restored.snapshot().zoomedTileId).toBe("tile-restored-1");
    });
  });
});

describe("タブ変数(setTabVar/getTabVar/listTabVars)", () => {
  test("set→getで同じ値が返る。上書きもできる", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;

    expect(ws.setTabVar(tabId, "status", "running")).toBe(true);
    expect(ws.getTabVar(tabId, "status")).toEqual({ found: true, value: "running" });

    expect(ws.setTabVar(tabId, "status", "done")).toBe(true);
    expect(ws.getTabVar(tabId, "status")).toEqual({ found: true, value: "done" });
  });

  test("未設定キーはfound:false, reason:not-set", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    expect(ws.getTabVar(tabId, "not-set-key")).toEqual({ found: false, reason: "not-set" });
  });

  test("listTabVarsは設定済みの全キーを返す。未設定なら空オブジェクト", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;

    expect(ws.listTabVars(tabId)).toEqual({});
    ws.setTabVar(tabId, "a", "1");
    ws.setTabVar(tabId, "b", "2");
    expect(ws.listTabVars(tabId)).toEqual({ a: "1", b: "2" });
  });

  test("存在しないtabIdはsetがfalse、getがtab-not-found、listがnull", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    expect(ws.setTabVar("not-found", "k", "v")).toBe(false);
    expect(ws.getTabVar("not-found", "k")).toEqual({ found: false, reason: "tab-not-found" });
    expect(ws.listTabVars("not-found")).toBeNull();
  });

  test("存在するtileIdをtabIdとして渡してもtab-not-found扱い（別ID空間）", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    expect(ws.setTabVar(tileId, "k", "v")).toBe(false);
    expect(ws.listTabVars(tileId)).toBeNull();
  });

  test("closeTabで閉じたタブの変数は消える", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    const secondTabId = ws.newTab(tileId) as string;
    ws.setTabVar(secondTabId, "k", "v");

    ws.closeTab(tileId, secondTabId);

    expect(ws.getTabVar(secondTabId, "k")).toEqual({ found: false, reason: "tab-not-found" });
  });

  test("タイル自体が畳まれて閉じられても、消えたのはそのタブの変数のみ", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    const firstTabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    ws.setTabVar(firstTabId, "k", "keep");
    ws.splitTile(firstTileId, "vertical");
    const splitTree = ws.snapshot().layout;
    const secondLeaf = (splitTree as typeof splitTree & { kind: "split" }).second as TileLeaf;
    ws.setTabVar(secondLeaf.activeTabId, "k", "v");

    ws.closeTab(secondLeaf.id, secondLeaf.activeTabId);

    expect(ws.getTabVar(secondLeaf.activeTabId, "k")).toEqual({
      found: false,
      reason: "tab-not-found",
    });
    expect(ws.getTabVar(firstTabId, "k")).toEqual({ found: true, value: "keep" });
  });

  test("同一タイル内の他タブを閉じても、残るタブの変数は消えない", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    const firstTabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    const secondTabId = ws.newTab(tileId) as string;
    ws.setTabVar(firstTabId, "k", "v");

    ws.closeTab(tileId, secondTabId);

    expect(ws.getTabVar(firstTabId, "k")).toEqual({ found: true, value: "v" });
  });

  test("同一タイル内の複数タブがそれぞれ独立したタブ変数を持てる（タブ単位化の主目的）", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    const tabA = (ws.snapshot().layout as TileLeaf).activeTabId;
    const tabB = ws.newTab(tileId) as string;

    ws.setTabVar(tabA, "agent_status", "working");
    ws.setTabVar(tabB, "agent_status", "idle");

    expect(ws.getTabVar(tabA, "agent_status")).toEqual({ found: true, value: "working" });
    expect(ws.getTabVar(tabB, "agent_status")).toEqual({ found: true, value: "idle" });
  });

  test("setTabVarはonDirtyを呼ぶ（サイドバーへの即時反映のため）", () => {
    const { factory } = createFakeSessionFactory();
    let dirtyCount = 0;
    const ws = createBoard(baseOpts({ createSession: factory, onDirty: () => dirtyCount++ }));
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    dirtyCount = 0;

    ws.setTabVar(tabId, "agent_status", "working");

    expect(dirtyCount).toBe(1);
  });

  test("存在しないtabIdへのsetTabVarはonDirtyを呼ばない", () => {
    const { factory } = createFakeSessionFactory();
    let dirtyCount = 0;
    const ws = createBoard(baseOpts({ createSession: factory, onDirty: () => dirtyCount++ }));
    dirtyCount = 0;

    ws.setTabVar("not-found", "k", "v");

    expect(dirtyCount).toBe(0);
  });
});

// スクロールはPTY出力を経由しないため、input/pasteと違いonOutput経由のonDirtyが起きない。
// handleScroll系がonDirtyを呼び忘れると、内部の表示位置は変わるのにwebviewへ再描画が
// 届かず「操作しても画面が動かない」という不具合になる（実機検証で発覚した回帰）
describe("handleScroll/handleScrollToTop/handleScrollToBottom", () => {
  test("handleScrollはonDirtyを呼ぶ（再描画をスケジュールするため）", () => {
    const { factory } = createFakeSessionFactory();
    let dirtyCount = 0;
    const ws = createBoard(baseOpts({ createSession: factory, onDirty: () => dirtyCount++ }));
    resolvePending(ws);
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    dirtyCount = 0;

    ws.handleScroll(tabId, -10);

    expect(dirtyCount).toBe(1);
  });

  test("handleScrollToTopはonDirtyを呼ぶ", () => {
    const { factory } = createFakeSessionFactory();
    let dirtyCount = 0;
    const ws = createBoard(baseOpts({ createSession: factory, onDirty: () => dirtyCount++ }));
    resolvePending(ws);
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    dirtyCount = 0;

    ws.handleScrollToTop(tabId);

    expect(dirtyCount).toBe(1);
  });

  test("handleScrollToBottomはonDirtyを呼ぶ", () => {
    const { factory } = createFakeSessionFactory();
    let dirtyCount = 0;
    const ws = createBoard(baseOpts({ createSession: factory, onDirty: () => dirtyCount++ }));
    resolvePending(ws);
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    dirtyCount = 0;

    ws.handleScrollToBottom(tabId);

    expect(dirtyCount).toBe(1);
  });

  test("存在しないtabIdへのhandleScrollはonDirtyを呼ばない", () => {
    const { factory } = createFakeSessionFactory();
    let dirtyCount = 0;
    const ws = createBoard(baseOpts({ createSession: factory, onDirty: () => dirtyCount++ }));
    dirtyCount = 0;

    ws.handleScroll("not-found", -10);
    ws.handleScrollToTop("not-found");
    ws.handleScrollToBottom("not-found");

    expect(dirtyCount).toBe(0);
  });
});

describe("タブ名・タイル名(setTabName/setTileName/listTabNames/listTileNames)", () => {
  test("set→listで同じ値が返る。上書きもできる", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;

    expect(ws.setTabName(tabId, "roadmap")).toBe(true);
    expect(ws.listTabNames()).toEqual({ [tabId]: "roadmap" });

    expect(ws.setTabName(tabId, "notes")).toBe(true);
    expect(ws.listTabNames()).toEqual({ [tabId]: "notes" });
  });

  test("空文字列（前後空白のみも含む）を渡すと名前が削除されデフォルトへ戻る", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    ws.setTileName(tileId, "作業ペイン");

    expect(ws.setTileName(tileId, "  ")).toBe(true);

    expect(ws.listTileNames()).toEqual({});
  });

  test("未設定のタブ・タイルはlistTabNames/listTileNamesに含まれない", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    expect(ws.listTabNames()).toEqual({});
    expect(ws.listTileNames()).toEqual({});
  });

  test("存在しないtabId/tileIdへのsetはfalseを返す", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    expect(ws.setTabName("not-found", "x")).toBe(false);
    expect(ws.setTileName("not-found", "x")).toBe(false);
  });

  test("closeTabで閉じたタブの名前は消える", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    const secondTabId = ws.newTab(tileId) as string;
    ws.setTabName(secondTabId, "sub");

    ws.closeTab(tileId, secondTabId);

    expect(ws.listTabNames()).toEqual({});
  });

  test("タイル自体が畳まれて閉じられると、そのタイル名も消える", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const firstTileId = (ws.snapshot().layout as TileLeaf).id;
    ws.setTileName(firstTileId, "keep");
    ws.splitTile(firstTileId, "vertical");
    const splitTree = ws.snapshot().layout;
    const secondLeaf = (splitTree as typeof splitTree & { kind: "split" }).second as TileLeaf;
    ws.setTileName(secondLeaf.id, "gone");

    ws.closeTab(secondLeaf.id, secondLeaf.activeTabId);

    expect(ws.listTileNames()).toEqual({ [firstTileId]: "keep" });
  });

  test("setTabName/setTileNameはonDirtyを呼ぶ（サイドバーへの即時反映のため）", () => {
    const { factory } = createFakeSessionFactory();
    let dirtyCount = 0;
    const ws = createBoard(baseOpts({ createSession: factory, onDirty: () => dirtyCount++ }));
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    dirtyCount = 0;

    ws.setTabName(tabId, "roadmap");
    ws.setTileName(tileId, "作業ペイン");

    expect(dirtyCount).toBe(2);
  });
});

describe("シェルプロセス終了時の挙動(onExit経由)", () => {
  test("複数タブがあるタイルで1つのプロセスが終了しても、そのタブだけ消えタイルは残る", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    ws.newTab(tileId);
    const leaf = ws.snapshot().layout as TileLeaf;
    const [firstTabId] = leaf.tabIds;

    created[0]?.opts.onExit?.(0);

    const after = ws.snapshot().layout as TileLeaf;
    expect(after.tabIds).not.toContain(firstTabId);
    expect(after.tabIds.length).toBe(1);
  });

  test("Board最後の1枚・最後のタブのプロセスが終了するとonAllTabsClosedが呼ばれる", () => {
    const { created, factory } = createFakeSessionFactory();
    let allClosed = false;
    const ws = createBoard(
      baseOpts({ createSession: factory, onAllTabsClosed: () => (allClosed = true) }),
    );
    resolvePending(ws);
    created[0]?.opts.onExit?.(0);
    expect(allClosed).toBe(true);
  });

  test("非0で終了したタブは閉じずに残し、終了した旨を表示する", () => {
    const { created, factory } = createFakeSessionFactory();
    let allClosed = false;
    const ws = createBoard(
      baseOpts({ createSession: factory, onAllTabsClosed: () => (allClosed = true) }),
    );
    resolvePending(ws);
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;

    created[0]?.opts.onExit?.(1);

    expect(allClosed).toBe(false);
    expect((ws.snapshot().layout as TileLeaf).tabIds).toEqual([tabId]);
    expect(ws.snapshot().exitedTabIds).toEqual([tabId]);
    expect(created[0]?.notices.join("")).toContain("exit code 1");
  });

  test("シグナルで落とされたタブ（code: null）も閉じずに残す", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    ws.newTab(tileId);
    resolvePending(ws);

    created[0]?.opts.onExit?.(null);

    expect((ws.snapshot().layout as TileLeaf).tabIds.length).toBe(2);
    expect(created[0]?.notices.join("")).toContain("シグナルで終了");
  });

  test("異常終了で残したタブはキー入力で閉じ、PTYへは送らない", () => {
    const { created, factory } = createFakeSessionFactory();
    let allClosed = false;
    const ws = createBoard(
      baseOpts({ createSession: factory, onAllTabsClosed: () => (allClosed = true) }),
    );
    resolvePending(ws);
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    created[0]?.opts.onExit?.(1);

    ws.handleInput(tabId, "a");

    expect(created[0]?.writes).toEqual([]);
    expect(allClosed).toBe(true);
  });

  test("異常終了で残したタブをrespawnすると、以後の入力は新しいPTYへ届く", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    created[0]?.opts.onExit?.(1);

    ws.respawnTab(tabId);
    ws.handleInput(tabId, "a");

    expect(created[1]?.writes).toEqual(["a"]);
    expect((ws.snapshot().layout as TileLeaf).tabIds).toEqual([tabId]);
  });
});

describe("getPersistableTabs", () => {
  test("terminalタブはkind/shell/name/varsを含む。値が未設定のキーは省略される", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(
      baseOpts({ createSession: factory, getDefaultShell: () => "/bin/bash" }),
    );
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    ws.setTabName(tabId, "work");
    ws.setTabVar(tabId, "cwd", "/home/eetann");

    expect(ws.getPersistableTabs()).toEqual({
      [tabId]: {
        kind: "terminal",
        shell: "/bin/bash",
        name: "work",
        vars: { cwd: "/home/eetann" },
      },
    });
  });

  test("メタ情報が何も無いterminalタブはkindのみ", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;

    expect(ws.getPersistableTabs()).toEqual({ [tabId]: { kind: "terminal" } });
  });

  test("browserタブはkind/urlを含み、名前・変数があればそれも含む", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    const tabId = ws.newBrowserTab(tileId, "https://example.com") as string;
    ws.setTabName(tabId, "docs");

    const persisted = ws.getPersistableTabs();
    expect(persisted[tabId]).toEqual({ kind: "browser", url: "https://example.com", name: "docs" });
  });
});

describe("adoptTab（popup.tsからの昇格編入。ADR 0006）", () => {
  test("フォーカス中タイルへタブを編入し、セッションを作り直さずtree/tabVars/shellへ反映する", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    const adopted = factory({ cols: 40, rows: 10 });
    const adoptedRecord = created[created.length - 1] as FakeSessionRecord;
    const countBeforeAdopt = created.length;

    const ok = ws.adoptTab("tab-adopted", adopted, {
      cols: 40,
      rows: 10,
      shell: "/bin/zsh",
      vars: { cwd: "/tmp/popup" },
    });

    expect(ok).toBe(true);
    expect(created.length).toBe(countBeforeAdopt); // 新規セッションは作られない（PTY再生成なし）
    const leaf = ws.snapshot().layout as TileLeaf;
    expect(leaf.id).toBe(tileId);
    expect(leaf.tabIds).toContain("tab-adopted");
    expect(leaf.activeTabId).toBe("tab-adopted");
    expect(ws.hasTab("tab-adopted")).toBe(true);
    expect(ws.getPersistableTabs()["tab-adopted"]).toEqual({
      kind: "terminal",
      shell: "/bin/zsh",
      vars: { cwd: "/tmp/popup" },
    });
    expect(adoptedRecord.disposed).toBe(false);
  });

  test("編入後のPTY終了はBoard側のタブclose処理として扱われ、編入前のコールバック（popup側）は呼ばれない", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    // 最後の1枚だと閉じた時にタイルごと消えてしまうため、編入先とは別にもう1タブ用意しておく
    ws.newTab(tileId);

    let popupOnExitCalled = false;
    const adopted = factory({
      cols: 40,
      rows: 10,
      onExit: () => {
        popupOnExitCalled = true;
      },
    });
    const adoptedRecord = created[created.length - 1] as FakeSessionRecord;
    ws.adoptTab("tab-adopted", adopted, { cols: 40, rows: 10 });

    // setCallbacksによってBoard側のonExitへ配線し直されているはず
    adoptedRecord.callbacks.onExit?.(0);

    expect(popupOnExitCalled).toBe(false);
    expect(ws.hasTab("tab-adopted")).toBe(false);
    const leaf = ws.snapshot().layout as TileLeaf;
    expect(leaf.tabIds).not.toContain("tab-adopted");
  });

  test("編入後のOSC7 cwd通知はBoard側のtabVar 'cwd' へ反映される", () => {
    const { created, factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    const adopted = factory({ cols: 40, rows: 10 });
    const adoptedRecord = created[created.length - 1] as FakeSessionRecord;
    ws.adoptTab("tab-adopted", adopted, { cols: 40, rows: 10 });

    adoptedRecord.callbacks.onPwdChanged?.("/repo/after-promote");

    expect(ws.getTabVar("tab-adopted", "cwd")).toEqual({
      found: true,
      value: "/repo/after-promote",
    });
  });
});

describe("getFocusedTabSnapshot", () => {
  test("フォーカス中タイルのアクティブタブのcols/rows/cwdを返す", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory, initialCols: 80, initialRows: 24 }));
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    ws.setTabVar(tabId, "cwd", "/home/eetann/work");

    expect(ws.getFocusedTabSnapshot()).toEqual({ cols: 80, rows: 24, cwd: "/home/eetann/work" });
  });

  test("cwd未報告の場合はcwd:undefined", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));

    expect(ws.getFocusedTabSnapshot()?.cwd).toBeUndefined();
  });
});

describe("ベル（BEL）", () => {
  test("セッションのonBellはtabId付きでBoardのonBellへ伝わる", () => {
    const { created, factory } = createFakeSessionFactory();
    const bells: string[] = [];
    const ws = createBoard(
      baseOpts({ createSession: factory, onBell: (tabId) => bells.push(tabId) }),
    );
    resolvePending(ws);
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;

    created[0]?.opts.onBell?.();

    expect(bells).toEqual([tabId]);
  });

  test("bellのタブ変数はsnapshot().bellTabIdsに現れ、clearBellで消える", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;

    ws.setTabVar(tabId, BELL_TAB_VAR, "1");
    expect(ws.snapshot().bellTabIds).toEqual([tabId]);

    expect(ws.clearBell(tabId)).toBe(true);
    expect(ws.snapshot().bellTabIds).toEqual([]);
  });

  test("listVisibleTabIdsは各タイルのアクティブタブだけを返す", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    const hiddenTabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    const shownTabId = ws.newTab(tileId);
    const split = ws.splitTile(tileId, "vertical");
    resolvePending(ws);
    if (!shownTabId || !split) throw new Error("newTab/splitTileに失敗した");

    expect(ws.listVisibleTabIds().sort()).toEqual([shownTabId, split.tabId].sort());
    expect(ws.listVisibleTabIds()).not.toContain(hiddenTabId);
  });

  test("ズーム中のlistVisibleTabIdsはそのタイルのアクティブタブだけになる", () => {
    const { factory } = createFakeSessionFactory();
    const ws = createBoard(baseOpts({ createSession: factory }));
    resolvePending(ws);
    const tileId = (ws.snapshot().layout as TileLeaf).id;
    const tabId = (ws.snapshot().layout as TileLeaf).activeTabId;
    ws.splitTile(tileId, "vertical");
    resolvePending(ws);

    ws.toggleZoomTile(tileId);

    expect(ws.listVisibleTabIds()).toEqual([tabId]);
  });
});

describe("WSLのタブのcwdの引き継ぎ", () => {
  function createWslBoard(platform: BoardOptions["platform"]) {
    const { created, factory } = createFakeSessionFactory();
    const board = createBoard(
      baseOpts({
        createSession: factory,
        getDefaultShell: () => "wsl.exe -d NixOS",
        ...(platform !== undefined ? { platform } : {}),
      }),
    );
    resolvePending(board);
    return { board, created, tile: board.snapshot().layout as TileLeaf };
  }

  test("Windowsでは、新しいタブのcwdをUNC形式へ変換する", () => {
    const { board, created, tile } = createWslBoard("win32");
    created[0]?.callbacks.onPwdChanged?.("/home/me/repo");
    board.newTab(tile.id);
    resolvePending(board);
    expect(created[1]?.opts.cwd).toBe("\\\\wsl.localhost\\NixOS\\home\\me\\repo");
    // タブ変数には、シェルが報告したままのパスを残す
    expect(board.listTabVars(tile.activeTabId)).toEqual({ cwd: "/home/me/repo" });
  });

  test("Windowsでは、分割したタイルのcwdのドライブマウントをドライブレターへ戻す", () => {
    const { board, created, tile } = createWslBoard("win32");
    created[0]?.callbacks.onPwdChanged?.("/mnt/c/Users/me");
    board.splitTile(tile.id, "vertical");
    resolvePending(board);
    expect(created[1]?.opts.cwd).toBe("C:\\Users\\me");
  });

  test("Windowsでは、復元したタブのcwdも変換する", () => {
    const { created, factory } = createFakeSessionFactory();
    const initialTree: TileNode = {
      kind: "leaf",
      id: "tile-r",
      tabIds: ["tab-r"],
      activeTabId: "tab-r",
    };
    const board = createBoard(
      baseOpts({
        createSession: factory,
        platform: "win32",
        initialTree,
        restoredMeta: {
          tabMeta: new Map<TabId, PersistedTab>([
            ["tab-r", { kind: "terminal", shell: "wsl.exe -d Ubuntu", vars: { cwd: "/srv" } }],
          ]),
          tileNames: new Map(),
          focusedTileId: null,
        },
      }),
    );
    resolvePending(board);
    expect(created[0]?.opts.cwd).toBe("\\\\wsl.localhost\\Ubuntu\\srv");
  });

  test("Windows以外では変換しない", () => {
    const { board, created, tile } = createWslBoard("darwin");
    created[0]?.callbacks.onPwdChanged?.("/home/me/repo");
    board.newTab(tile.id);
    resolvePending(board);
    expect(created[1]?.opts.cwd).toBe("/home/me/repo");
  });
});
