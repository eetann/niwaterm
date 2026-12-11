import { describe, expect, test } from "./testing";
import {
  buildTreeFromPersisted,
  parsePersistedState,
  type PersistedTab,
  type PersistedTileNode,
  type PersistTreeContext,
  toPersistedTileNode,
} from "./persistence";
import type { TileNode } from "./tile-layout";

function counter(prefix: string) {
  let n = 0;
  return () => `${prefix}-${n++}`;
}

describe("toPersistedTileNode", () => {
  test("leafはtabs配列とactiveTabIndexに変換される", () => {
    const tree: TileNode = {
      kind: "leaf",
      id: "tile-1",
      tabIds: ["tab-1", "tab-2", "tab-3"],
      activeTabId: "tab-2",
    };
    const ctx: PersistTreeContext = { focusedTileId: "tile-999", tabs: {}, tileNames: {} };
    expect(toPersistedTileNode(tree, ctx)).toEqual({
      kind: "leaf",
      tabs: [{ kind: "terminal" }, { kind: "terminal" }, { kind: "terminal" }],
      activeTabIndex: 1,
    });
  });

  test("tabsのメタ情報（terminal/browser）がctx.tabs経由で反映される", () => {
    const tree: TileNode = {
      kind: "leaf",
      id: "tile-1",
      tabIds: ["tab-1", "tab-2"],
      activeTabId: "tab-1",
    };
    const ctx: PersistTreeContext = {
      focusedTileId: "tile-999",
      tabs: {
        "tab-1": { kind: "terminal", shell: "wsl.exe -d NixOS", vars: { cwd: "/home/eetann" } },
        "tab-2": { kind: "browser", url: "https://example.com" },
      },
      tileNames: {},
    };
    const result = toPersistedTileNode(tree, ctx) as PersistedTileNode & { kind: "leaf" };
    expect(result.tabs).toEqual([
      { kind: "terminal", shell: "wsl.exe -d NixOS", vars: { cwd: "/home/eetann" } },
      { kind: "browser", url: "https://example.com" },
    ]);
  });

  test("フォーカスされているleafのみfocused:trueが付き、他は省略される", () => {
    const tree: TileNode = {
      kind: "split",
      id: "split-1",
      direction: "row",
      ratio: 0.5,
      first: { kind: "leaf", id: "tile-1", tabIds: ["tab-1"], activeTabId: "tab-1" },
      second: { kind: "leaf", id: "tile-2", tabIds: ["tab-2"], activeTabId: "tab-2" },
    };
    const ctx: PersistTreeContext = { focusedTileId: "tile-2", tabs: {}, tileNames: {} };
    const result = toPersistedTileNode(tree, ctx) as PersistedTileNode & { kind: "split" };
    expect((result.first as PersistedTileNode & { kind: "leaf" }).focused).toBeUndefined();
    expect((result.second as PersistedTileNode & { kind: "leaf" }).focused).toBe(true);
  });

  test("タイル名が設定されていればname、未設定ならキー自体が省略される", () => {
    const tree: TileNode = {
      kind: "split",
      id: "split-1",
      direction: "row",
      ratio: 0.5,
      first: { kind: "leaf", id: "tile-1", tabIds: ["tab-1"], activeTabId: "tab-1" },
      second: { kind: "leaf", id: "tile-2", tabIds: ["tab-2"], activeTabId: "tab-2" },
    };
    const ctx: PersistTreeContext = {
      focusedTileId: "tile-999",
      tabs: {},
      tileNames: { "tile-1": "editor" },
    };
    const result = toPersistedTileNode(tree, ctx) as PersistedTileNode & { kind: "split" };
    expect((result.first as PersistedTileNode & { kind: "leaf" }).name).toBe("editor");
    expect((result.second as PersistedTileNode & { kind: "leaf" }).name).toBeUndefined();
  });

  test("splitは再帰的に変換され、direction/ratioが保持される", () => {
    const tree: TileNode = {
      kind: "split",
      id: "split-1",
      direction: "row",
      ratio: 0.3,
      first: { kind: "leaf", id: "tile-1", tabIds: ["tab-1"], activeTabId: "tab-1" },
      second: {
        kind: "split",
        id: "split-2",
        direction: "column",
        ratio: 0.5,
        first: { kind: "leaf", id: "tile-2", tabIds: ["tab-2"], activeTabId: "tab-2" },
        second: { kind: "leaf", id: "tile-3", tabIds: ["tab-3"], activeTabId: "tab-3" },
      },
    };
    const ctx: PersistTreeContext = { focusedTileId: "tile-999", tabs: {}, tileNames: {} };
    expect(toPersistedTileNode(tree, ctx)).toEqual({
      kind: "split",
      direction: "row",
      ratio: 0.3,
      first: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 },
      second: {
        kind: "split",
        direction: "column",
        ratio: 0.5,
        first: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 },
        second: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 },
      },
    });
  });
});

describe("buildTreeFromPersisted", () => {
  test("leafはtabs分のtabIdsを新規採番して再構築する", () => {
    const node: PersistedTileNode = {
      kind: "leaf",
      tabs: [{ kind: "terminal" }, { kind: "terminal" }, { kind: "terminal" }],
      activeTabIndex: 1,
    };
    const { tree } = buildTreeFromPersisted(node, counter("tile"), counter("tab"));
    expect(tree).toEqual({
      kind: "leaf",
      id: "tile-0",
      tabIds: ["tab-0", "tab-1", "tab-2"],
      activeTabId: "tab-1",
    });
  });

  test("terminal/browserのtabMetaがtabId単位で復元される", () => {
    const terminalTab: PersistedTab = {
      kind: "terminal",
      shell: "wsl.exe -d NixOS",
      vars: { cwd: "/home/eetann" },
      name: "work",
    };
    const browserTab: PersistedTab = { kind: "browser", url: "https://example.com" };
    const node: PersistedTileNode = {
      kind: "leaf",
      tabs: [terminalTab, browserTab],
      activeTabIndex: 0,
    };
    const { tree, tabMeta } = buildTreeFromPersisted(node, counter("tile"), counter("tab"));
    const tabIds = tree.kind === "leaf" ? tree.tabIds : [];
    expect(tabMeta.get(tabIds[0])).toEqual(terminalTab);
    expect(tabMeta.get(tabIds[1])).toEqual(browserTab);
  });

  test("タイル名が命名済みleafのtileIdに紐づく", () => {
    const node: PersistedTileNode = {
      kind: "split",
      direction: "row",
      ratio: 0.5,
      first: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0, name: "left" },
      second: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 },
    };
    const { tree, tileNames } = buildTreeFromPersisted(node, counter("tile"), counter("tab"));
    const firstId = tree.kind === "split" && tree.first.id;
    const secondId = tree.kind === "split" && tree.second.id;
    expect(tileNames.get(firstId as string)).toBe("left");
    expect(tileNames.has(secondId as string)).toBe(false);
  });

  test("focused: trueのleafの新tileIdがfocusedTileIdになる", () => {
    const node: PersistedTileNode = {
      kind: "split",
      direction: "row",
      ratio: 0.5,
      first: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 },
      second: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0, focused: true },
    };
    const { tree, focusedTileId } = buildTreeFromPersisted(node, counter("tile"), counter("tab"));
    const secondId = tree.kind === "split" && tree.second.id;
    expect(focusedTileId).toBe(secondId as string);
  });

  test("focusedが無指定の場合はnullになる", () => {
    const node: PersistedTileNode = {
      kind: "leaf",
      tabs: [{ kind: "terminal" }],
      activeTabIndex: 0,
    };
    const { focusedTileId } = buildTreeFromPersisted(node, counter("tile"), counter("tab"));
    expect(focusedTileId).toBeNull();
  });

  test("splitは再帰的に再構築される", () => {
    const node: PersistedTileNode = {
      kind: "split",
      direction: "row",
      ratio: 0.4,
      first: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 },
      second: {
        kind: "leaf",
        tabs: [{ kind: "terminal" }, { kind: "terminal" }],
        activeTabIndex: 1,
      },
    };
    const { tree } = buildTreeFromPersisted(node, counter("tile"), counter("tab"));
    expect(tree).toEqual({
      kind: "split",
      id: "tile-0",
      direction: "row",
      ratio: 0.4,
      first: { kind: "leaf", id: "tile-1", tabIds: ["tab-0"], activeTabId: "tab-0" },
      second: { kind: "leaf", id: "tile-2", tabIds: ["tab-1", "tab-2"], activeTabId: "tab-2" },
    });
  });

  test("tabsが空配列の場合は1件のterminalタブとして扱う", () => {
    const node: PersistedTileNode = { kind: "leaf", tabs: [], activeTabIndex: 0 };
    const { tree, tabMeta } = buildTreeFromPersisted(node, counter("tile"), counter("tab"));
    const tabIds = tree.kind === "leaf" ? tree.tabIds : [];
    expect(tabIds).toEqual(["tab-0"]);
    expect(tabMeta.get("tab-0")).toEqual({ kind: "terminal" });
  });

  test("activeTabIndexが範囲外なら末尾にクランプする", () => {
    const node: PersistedTileNode = {
      kind: "leaf",
      tabs: [{ kind: "terminal" }, { kind: "terminal" }],
      activeTabIndex: 99,
    };
    const { tree } = buildTreeFromPersisted(node, counter("tile"), counter("tab"));
    expect(tree.kind === "leaf" && tree.activeTabId).toBe("tab-1");
  });

  test("toPersistedTileNode -> buildTreeFromPersisted -> toPersistedTileNode でラウンドトリップする", () => {
    const original: TileNode = {
      kind: "split",
      id: "s1",
      direction: "column",
      ratio: 0.25,
      first: { kind: "leaf", id: "t1", tabIds: ["a", "b"], activeTabId: "b" },
      second: { kind: "leaf", id: "t2", tabIds: ["c"], activeTabId: "c" },
    };
    const ctx: PersistTreeContext = {
      focusedTileId: "t2",
      tabs: {
        a: { kind: "terminal", name: "shell-a" },
        b: { kind: "terminal", vars: { cwd: "/tmp" } },
        c: { kind: "browser", url: "https://example.com" },
      },
      tileNames: { t1: "left-tile" },
    };
    const persisted = toPersistedTileNode(original, ctx);
    const { tree, tabMeta, tileNames, focusedTileId } = buildTreeFromPersisted(
      persisted,
      counter("tile"),
      counter("tab"),
    );
    const rebuiltCtx: PersistTreeContext = {
      focusedTileId: focusedTileId ?? "",
      tabs: Object.fromEntries(tabMeta),
      tileNames: Object.fromEntries(tileNames),
    };
    expect(toPersistedTileNode(tree, rebuiltCtx)).toEqual(persisted);
  });
});

describe("parsePersistedState", () => {
  const leaf = { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 };
  const v3 = {
    version: 3,
    workspaces: [{ boards: [{ layout: leaf }], activeBoardIndex: 0 }],
    activeWorkspaceIndex: 0,
  };

  test("今の版はそのまま返す", () => {
    expect(parsePersistedState(v3)).toEqual(v3 as never);
  });

  test("Board 0個のワークスペースも有効", () => {
    const state = { ...v3, workspaces: [{ boards: [], activeBoardIndex: 0 }] };
    expect(parsePersistedState(state)).toEqual(state as never);
  });

  test("version 2は、レイアウトをBoard 1個へ読み替える", () => {
    const v2 = {
      version: 2,
      workspaces: [{ layout: leaf, name: "仕事" }],
      activeWorkspaceIndex: 0,
    };
    expect(parsePersistedState(v2)).toEqual({
      ...v3,
      workspaces: [{ boards: [{ layout: leaf }], activeBoardIndex: 0, name: "仕事" }],
    } as never);
  });

  test("形が合わないデータはnull", () => {
    const broken: unknown[] = [
      null,
      "text",
      [],
      {},
      { ...v3, version: 4 },
      { ...v3, activeWorkspaceIndex: "0" },
      { ...v3, workspaces: [{ boards: [{ layout: { kind: "unknown" } }], activeBoardIndex: 0 }] },
      { ...v3, workspaces: [{ boards: [{ layout: leaf, phase: 1 }], activeBoardIndex: 0 }] },
    ];
    for (const data of broken) expect(parsePersistedState(data)).toBeNull();
  });
});
