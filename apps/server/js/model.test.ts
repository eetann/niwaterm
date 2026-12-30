import { describe, expect, test } from "bun:test";
import {
  resolveBoard,
  resolveResume,
  resolveTerminal,
} from "../../../packages/core/config-resolve";
import type { StateFiles } from "../../../packages/core/state-files";
import { createServerModel, type ServerModelOptions } from "./model";
import { createServerSessions, type SessionHost } from "./session";
import type { Terminals } from "./terminals";

function memoryFiles(initial: Record<string, string> = {}): StateFiles & {
  files: Record<string, string>;
  /** 最初の書き込みで決着する */
  written: Promise<void>;
} {
  const files = { ...initial };
  const first = Promise.withResolvers<void>();
  return {
    files,
    written: first.promise,
    read: (name) => files[name] ?? null,
    write: (name, text) => {
      files[name] = text;
      first.resolve();
    },
  };
}

function setup(overrides: Partial<ServerModelOptions> = {}) {
  const spawned: SpawnTerminalOptions[] = [];
  const terminals: Terminals = {
    spawn(options) {
      spawned.push(options);
      return `t${spawned.length}`;
    },
    kill() {},
    handlers: {},
    count: () => spawned.length,
    event() {},
  };
  const noop = () => {};
  const host: SessionHost = {
    writeTerminal: noop,
    writeTerminalBytes: noop,
    pasteTerminal: noop,
    runTerminalCommand: noop,
    noticeTerminal: noop,
    setTerminalScrollback: noop,
    resizeTerminal: noop,
    captureTerminal: () => "",
    log: noop,
  };
  let changes = 0;
  const logs: string[] = [];
  const model = createServerModel({
    createSession: createServerSessions(host, terminals, "linux"),
    platform: "linux",
    stateFiles: null,
    dirExists: () => true,
    log: (_level, message) => logs.push(message),
    onChanged: () => {
      changes += 1;
    },
    onAllClosed: noop,
    ...overrides,
  });
  return { model, spawned, logs, changes: () => changes };
}

/** フォーカス中のウィンドウの最初のタブとタイル */
function firstTab(model: ReturnType<typeof setup>["model"]) {
  const board = model.snapshot().windows[0]?.state?.workspace.board;
  const layout = board?.layout;
  if (layout?.kind !== "leaf") throw new Error("expected a single tile");
  return { tileId: layout.id, tabId: layout.tabIds[0] as string };
}

describe("createServerModel", () => {
  test("大きさが届くまでタブのシェルを起動しない。起動には設定のシェルを使う", () => {
    const s = setup();
    s.model.setConfig({
      defaultShell: "fish",
      workspaceDefaultCwd: undefined,
      board: resolveBoard(null),
      terminal: resolveTerminal(null),
      resume: resolveResume(null),
    });
    expect(s.spawned).toEqual([]);
    const { tabId } = firstTab(s.model);
    s.model.call({ method: "handleResize", args: [tabId, 100, 30, 8, 18] });
    expect(s.spawned).toHaveLength(1);
    expect(s.spawned[0]).toMatchObject({ cols: 100, rows: 30 });
    expect(s.spawned[0]?.argv?.[0]).toBe("fish");
  });

  test("同じ処理の中の変化は1回の知らせにまとめる", async () => {
    const s = setup();
    const { tileId } = firstTab(s.model);
    s.model.call({ method: "splitTile", args: [tileId, "vertical"] });
    s.model.call({ method: "splitTile", args: [tileId, "horizontal"] });
    const before = s.changes();
    await Promise.resolve();
    expect(s.changes()).toBe(before + 1);
  });

  test("モデルの関数だけを呼べる", () => {
    const s = setup();
    expect(() => s.model.call({ method: "toString" })).toThrow("unknown model method");
    expect(() => s.model.call({ method: "nope" })).toThrow("unknown model method");
    expect(() => s.model.call({ method: 1 })).toThrow("method must be a string");
    expect(s.model.call({ method: "getFocusedWindowId" })).toBe(s.model.snapshot().focusedWindowId);
  });

  test("状態をまとめて保存し、次の起動で復元する", async () => {
    const files = memoryFiles();
    const first = setup({ stateFiles: files });
    const { tileId } = firstTab(first.model);
    first.model.call({ method: "splitTile", args: [tileId, "vertical"] });
    expect(files.files["workspaces.json"]).toBeUndefined();
    await files.written;
    expect(files.files["workspaces.json"]).toContain('"split"');

    const second = setup({ stateFiles: files });
    const layout = second.model.snapshot().windows[0]?.state?.workspace.board?.layout;
    expect(layout?.kind).toBe("split");
  });

  test("前回の状態を読めなければ、上書きしないよう保存を止める", async () => {
    const files = memoryFiles({ "workspaces.json": "{broken" });
    const s = setup({ stateFiles: files });
    expect(s.logs.join("\n")).toContain("保存を止めます");
    const { tileId } = firstTab(s.model);
    s.model.call({ method: "splitTile", args: [tileId, "vertical"] });
    s.model.flush();
    expect(files.files["workspaces.json"]).toBe("{broken");
  });
});
