import { describe, expect, test } from "./testing";
import {
  type GuiCall,
  type GuiFeatures,
  guiFeatureHandlers,
  remoteGuiFeatures,
} from "./gui-features";
import { GuiUnavailableError } from "./ipc-handler";

/** 呼ばれた機能と引数を記録する、GUI側の手元の機能 */
function recordingFeatures() {
  const calls: unknown[][] = [];
  const record =
    <T>(name: string, value: T) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
      return value;
    };
  const features: GuiFeatures = {
    getCustomViews: record("getCustomViews", [
      { id: "notes", name: "Notes", icon: "N", url: "file:///n.html", handlerNames: [] },
    ]),
    activateWindow: record("activateWindow", undefined),
    browserBridge: {
      navigate: async (...args) => record("navigate", { ok: true as const })(...args),
      reload: async (...args) => record("reload", { ok: true as const })(...args),
      getText: async (...args) => record("getText", { ok: true as const, text: "t" })(...args),
      getHtml: async (...args) => record("getHtml", { ok: true as const, html: "h" })(...args),
      getUrl: async (...args) => record("getUrl", { ok: true as const, url: "u" })(...args),
    },
    increaseFontSize: record("increase", 15),
    decreaseFontSize: record("decrease", 13),
    resetFontSize: record("reset", 14),
    sendNotification: record("notify", undefined),
    listKeybindings: record("keybindings", { prefix: null, repeatTimeoutMs: 500, entries: [] }),
    getConfigSummary: record("summary", {
      configFile: "c",
      configFileLoaded: true,
      loadError: null,
      diagnostics: [],
      sections: [],
    }),
    setSidebarView: record("sidebar", undefined),
    revealHoverButton: record("reveal", undefined),
    statusBarOps: {
      refresh: record("refresh", { ok: true as const }),
      toggle: record("toggle", { ok: true as const, visible: false }),
    },
  };
  return { features, calls };
}

/** 制御チャネルと同じく、引数と結果をJSONに通してGUI側のハンドラーへ届ける */
function connect(features: GuiFeatures): GuiCall {
  const handlers = guiFeatureHandlers(features);
  return async (method, params) => {
    const handler = handlers[method];
    if (handler === undefined) throw new Error(`unknown method: ${method}`);
    const result = await handler(JSON.parse(JSON.stringify(params)));
    return JSON.parse(JSON.stringify(result ?? null));
  };
}

describe("remoteGuiFeatures", () => {
  test("GUI側の機能へ、同じ引数で届いて結果が返る", async () => {
    const { features, calls } = recordingFeatures();
    const remote = remoteGuiFeatures(connect(features));

    expect((await remote.getCustomViews())[0]?.id).toBe("notes");
    await remote.activateWindow("w2");
    await remote.activateWindow();
    expect(await remote.browserBridge.navigate("tab-1", "https://example.com")).toEqual({
      ok: true,
    });
    expect(await remote.browserBridge.reload("tab-1", true)).toEqual({ ok: true });
    expect(await remote.browserBridge.getText("tab-1")).toEqual({ ok: true, text: "t" });
    expect(await remote.browserBridge.getHtml("tab-1")).toEqual({ ok: true, html: "h" });
    expect(await remote.browserBridge.getUrl("tab-1")).toEqual({ ok: true, url: "u" });
    expect(await remote.increaseFontSize()).toBe(15);
    expect(await remote.decreaseFontSize()).toBe(13);
    expect(await remote.resetFontSize()).toBe(14);
    await remote.sendNotification({ title: "done", body: "b" });
    expect((await remote.listKeybindings()).repeatTimeoutMs).toBe(500);
    expect((await remote.getConfigSummary()).configFile).toBe("c");
    await remote.setSidebarView("notes", null);
    await remote.revealHoverButton("tab-1", null);
    expect(await remote.statusBarOps.refresh(undefined)).toEqual({ ok: true });
    expect(await remote.statusBarOps.refresh("git")).toEqual({ ok: true });
    expect(await remote.statusBarOps.toggle(true)).toEqual({ ok: true, visible: false });

    expect(calls).toEqual([
      ["getCustomViews"],
      ["activateWindow", "w2"],
      ["activateWindow", null],
      ["navigate", "tab-1", "https://example.com"],
      ["reload", "tab-1", true],
      ["getText", "tab-1"],
      ["getHtml", "tab-1"],
      ["getUrl", "tab-1"],
      ["increase"],
      ["decrease"],
      ["reset"],
      ["notify", { title: "done", body: "b" }],
      ["keybindings"],
      ["summary"],
      ["sidebar", "notes", null],
      ["reveal", "tab-1", null],
      ["refresh", undefined],
      ["refresh", "git"],
      ["toggle", true],
    ]);
  });

  test("GUIが居なければ失敗するが、ウィンドウの前面化だけは何もせず終わる", async () => {
    const remote = remoteGuiFeatures(async () => {
      throw new GuiUnavailableError();
    });
    await remote.activateWindow("w1");
    await expect(remote.increaseFontSize()).rejects.toBeInstanceOf(GuiUnavailableError);
    await expect(remote.browserBridge.getUrl("tab-1")).rejects.toBeInstanceOf(GuiUnavailableError);
  });

  test("前面化でもGUIが居ないこと以外の失敗は伝える", async () => {
    const remote = remoteGuiFeatures(async () => {
      throw new Error("boom");
    });
    await expect(remote.activateWindow("w1")).rejects.toThrow("boom");
  });
});
