import type { NiwatermConfig, StatusBarContext, StatusBarValue } from "@niwaterm/config";
import { createMemoryRememberedValuesStore } from "./command-templates";
import {
  CONFIG_METHODS,
  componentValuesOf,
  createServerConfig,
  GUI_COMPONENT_VALUES,
  keybindHandlerAt,
  keybindLocationOf,
  type RemoteCall,
  remoteComponentEvaluator,
  remoteHandlesOf,
} from "./config-remote";
import { type ResolvedConfig, resolveConfig } from "./config-resolve";
import { describe, expect, test } from "./testing";
import { createWorkspaceManager } from "./workspace-manager";

function resolve(config: NiwatermConfig): ResolvedConfig {
  return resolveConfig(config, null, {
    host: {
      platform: "linux",
      resolveBackgroundImage: (value) => value,
      resolveConfigFile: (path) => ({ path, url: `file:///${path}`, exists: false }),
    },
    detectedShellProfiles: [],
    niwaApi: {
      workspaceManager: createWorkspaceManager({
        initialCols: 80,
        initialRows: 24,
        onDirty: () => {},
        onAllWorkspacesClosed: () => {},
        createSession: () => {
          throw new Error("端末セッションは使わない");
        },
      }),
      clipboard: { read: async () => "", write: () => {} },
      runShell: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
      now: () => 0,
      getShellRunEnv: () => ({}),
      sendNotification: () => {},
      reloadConfig: async () => {},
      openLinkExternal: () => {},
    },
    rememberedValues: createMemoryRememberedValuesStore(),
    openCommandTemplate: () => {},
  });
}

/** 制御チャネルと同じく、引数と結果をJSONに通して相手のハンドラーへ届ける */
function connect(handlers: Record<string, (params: unknown) => unknown>): RemoteCall {
  return async (method, params) => {
    const handler = handlers[method];
    if (handler === undefined) throw new Error(`unknown method: ${method}`);
    const result = await handler(JSON.parse(JSON.stringify(params ?? null)));
    return JSON.parse(JSON.stringify(result ?? null));
  };
}

const flush = () => new Promise((done) => setTimeout(done, 0));

describe("キー割り当ての関数の場所", () => {
  test("評価順の番号が違っても、同じキーに割り当てた関数を指す", () => {
    const gui = resolve({
      keybindings: (niwa) => {
        niwa.keybind("y", () => {});
        niwa.keybind("z", () => {});
      },
    });
    const server = resolve({
      keybindings: (niwa) => {
        niwa.keybind("z", () => {});
      },
    });
    const guiId = (gui.keybindings.bindings?.["z"] as { id: string } | undefined)?.id ?? "";
    const serverId = (server.keybindings.bindings?.["z"] as { id: string } | undefined)?.id ?? "";
    expect(guiId).not.toBe(serverId);

    const location = keybindLocationOf(gui.keybindings, guiId);
    expect(location).toEqual({ table: "bindings", key: "z" });
    expect(keybindHandlerAt(server.keybindings, location!)).toBe(serverId);
    expect(keybindLocationOf(gui.keybindings, "handler-999")).toBeNull();
    expect(keybindHandlerAt(server.keybindings, { table: "bindings", key: "y" })).toBeNull();
  });
});

/** サーバーとGUIの設定を同じ設定から作り、GUIの関数を呼ぶ口をサーバーへ繋ぐ */
function setup(config: (calls: string[]) => NiwatermConfig) {
  const calls: string[] = [];
  const serverResolved = resolve(config(calls));
  const guiCalls: string[] = [];
  // GUIの設定VMの関数が呼ばれたら分かるように、別の記録先で評価する
  const guiResolved = resolve(config(guiCalls));
  const fromGui: Array<{ method: string; params: unknown }> = [];
  const server = createServerConfig({
    resolved: () => serverResolved,
    gui: async (method, params) => {
      fromGui.push({ method, params });
      return null;
    },
    log: (message) => calls.push(`log: ${message}`),
  });
  server.rebuild();
  const call = connect(server.handlers);
  let answered = 0;
  const handles = remoteHandlesOf(guiResolved, call, {
    onHoverButtonsAnswered: () => {
      answered += 1;
    },
    log: (message) => calls.push(`gui log: ${message}`),
  });
  return { calls, guiCalls, handles, call, fromGui, server, answered: () => answered };
}

describe("remoteHandlesOf", () => {
  test("キー割り当て・リンク・コマンドテンプレートの関数はサーバーの設定VMで動く", async () => {
    const { calls, guiCalls, handles } = setup((log) => ({
      keybindings: (niwa) => {
        niwa.keybind("z", () => {
          log.push("z");
        });
      },
      commandTemplates: [{ id: "greet", name: "greet", command: "echo {{who}}" }],
    }));
    await handles.runKeybindHandler("handler-0");
    expect(calls).toEqual(["z"]);
    expect(guiCalls).toEqual([]);

    expect(await handles.commandTemplates.submit("greet", { who: "niwa" })).toEqual({
      ok: true,
      text: "echo niwa",
    });
    expect(await handles.commandTemplates.submit("greet", { who: "" })).toMatchObject({
      ok: false,
    });
  });

  test("ホバーボタンは帯を張るかの答えが届いてから出し、項目の組み立てと実行はサーバーで行う", async () => {
    const { calls, guiCalls, handles, answered } = setup((log) => ({
      hoverButtons: [
        {
          position: "right",
          show: (ctx) => ctx.vars["x"] === "1",
          items: () => [{ label: "L", run: () => void log.push("run") }],
        },
      ],
    }));
    const ctx = { tabId: "tab-1", cwd: undefined, vars: { x: "1" }, tabName: undefined };
    expect(handles.hoverButtonsHandle.activeIdsByTab([ctx])).toEqual({ "tab-1": [] });
    await flush();
    expect(answered()).toBe(1);
    expect(handles.hoverButtonsHandle.activeIdsByTab([ctx])).toEqual({ "tab-1": ["right"] });
    // 同じ状況ではもう問い合わせない
    await flush();
    expect(answered()).toBe(1);

    const [entry] = await handles.hoverButtonsHandle.build(ctx, "right");
    expect(entry?.label).toBe("L");
    await handles.hoverButtonsHandle.run("tab-1", "right", entry!.id);
    expect(calls).toEqual(["run"]);
    expect(guiCalls).toEqual([]);
  });

  test("選択メニューとカスタムビューのハンドラはサーバーで動き、失敗はエラーで返す", async () => {
    const { calls, handles } = setup((log) => ({
      mouse: {
        selectionMenu: (selection) => [
          { label: `copy ${selection.text}`, run: () => void log.push(`menu ${selection.text}`) },
        ],
      },
    }));
    const selection = { text: "abc", tabId: "tab-1", tileId: "tile-1", cwd: undefined };
    const [item] = await handles.selectionMenu.build(selection);
    expect(item?.label).toBe("copy abc");
    await handles.selectionMenu.run(item!.id);
    expect(calls).toEqual(["menu abc"]);

    expect(await handles.customViewHandlers.run("nope", "x", undefined)).toMatchObject({
      ok: false,
    });
  });

  test("サーバーの関数が失敗したら、GUIの呼び出しも失敗する", async () => {
    const { handles } = setup(() => ({}));
    await expect(handles.runKeybindHandler("handler-0")).rejects.toThrow();
  });
});

describe("remoteComponentEvaluator", () => {
  const ctx: StatusBarContext = {
    windowId: "main",
    workspaceId: "w",
    workspaceName: "W",
    boardId: "b",
    boardName: "B",
    tabId: "tab-1",
    cwd: "/home/me/src",
    vars: {},
    tabName: undefined,
  };

  test("部品はサーバーで評価し、値をGUIへ送る。ホームが変われば評価し直す", async () => {
    const { calls, call, fromGui, server } = setup((log) => ({
      statusBar: {
        left: [],
        right: [
          {
            render: (c) => {
              log.push(`render ${c.tabId}`);
              return c.tabId ?? "";
            },
            run: () => void log.push("clicked"),
          },
          { source: "builtin:cwd" },
        ],
      },
    }));
    let home = "/home/me";
    const evaluator = remoteComponentEvaluator(
      call,
      { kind: "statusBar", itemIds: ["right-0", "right-1"], homeDirOf: () => home, hidden: false },
      (message) => calls.push(`gui log: ${message}`),
    );
    evaluator.update("main", ctx);
    await flush();
    await flush();
    const valuesOf = () =>
      fromGui
        .filter((m) => m.method === GUI_COMPONENT_VALUES)
        .map((m) => componentValuesOf(m.params)?.values as Record<string, StatusBarValue>);
    // 最初の状況では1回だけ評価する
    expect(calls.filter((c) => c === "render tab-1")).toHaveLength(1);
    expect(valuesOf().at(-1)?.["right-0"]?.text).toBe("tab-1");
    expect(valuesOf().at(-1)?.["right-1"]?.text).toBe("~/src");

    // 同じ状況は送り直さない
    const sentBefore = fromGui.length;
    evaluator.update("main", ctx);
    await flush();
    expect(fromGui.length).toBe(sentBefore);

    home = "/home";
    expect(evaluator.refresh()).toBe(true);
    await flush();
    await flush();
    expect(valuesOf().at(-1)?.["right-1"]?.text).toBe("~/me/src");

    expect(evaluator.refresh("nope")).toBe(false);
    await evaluator.run("main", "right-0");
    expect(calls).toContain("clicked");

    // 設定を解き直しても、GUIから届いた状況で評価し直す
    const before = calls.filter((c) => c === "render tab-1").length;
    server.rebuild();
    await flush();
    expect(calls.filter((c) => c === "render tab-1").length).toBeGreaterThan(before);
    server.dispose();
  });

  test("部品の呼び出しは名前で揃っている", () => {
    expect(CONFIG_METHODS.componentUpdate).toBe("config.component.update");
    expect(componentValuesOf({ kind: "nope", windowId: "w", values: {} })).toBeNull();
  });
});
