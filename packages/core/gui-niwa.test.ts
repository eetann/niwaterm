import type { NiwaUiDialogResult, UiElement, UiFormValues } from "@niwaterm/config";
import { describe, expect, test } from "./testing";
import type { GuiCall } from "./gui-features";
import { type GuiNiwaFeatures, guiNiwaHandlers, remoteGuiNiwa } from "./gui-niwa";
import { GuiUnavailableError } from "./ipc-handler";
import type { NiwaUiDialogRequest } from "./niwa-ui";
import type { WindowId } from "./window-manager";

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value ?? null)) as T;

const tree = (label: string): UiElement => ({
  $ui: "dialog",
  props: { title: label },
  children: [],
});

/** GUI側の手元の機能。開いたダイアログは`dialogs`から操作する */
function guiSide() {
  const calls: unknown[][] = [];
  const dialogs: Array<{
    request: NiwaUiDialogRequest;
    finish(result: NiwaUiDialogResult | null): void;
    updates: UiElement[];
    closed: boolean;
  }> = [];
  const features: GuiNiwaFeatures = {
    clipboard: {
      read: async () => "copied",
      write: (text) => void calls.push(["write", text]),
    },
    openLinkExternal: (url) => void calls.push(["open", url]),
    openCommandTemplate: (id) => void calls.push(["template", id]),
    ui: {
      select: async (request) => (calls.push(["select", request]), 1),
      input: async (request) => (calls.push(["input", request]), "typed"),
      confirm: async (request) => (calls.push(["confirm", request]), true),
      toast: (request) => void calls.push(["toast", request]),
      dialog(request) {
        let finish: (result: NiwaUiDialogResult | null) => void = () => {};
        const result = new Promise<NiwaUiDialogResult | null>((resolve) => {
          finish = resolve;
        });
        const entry = { request, finish, updates: [] as UiElement[], closed: false };
        dialogs.push(entry);
        return {
          result,
          update: (next) => void entry.updates.push(next),
          close: () => {
            entry.closed = true;
            finish(null);
          },
        };
      },
    },
    isWindowFocused: (windowId) => windowId === "w1",
  };
  return { features, calls, dialogs };
}

/** 制御チャネルと同じく、引数と結果をJSONに通して届ける */
function connect(gui: ReturnType<typeof guiSide>) {
  const logs: string[] = [];
  let toServer: Record<string, (params: unknown) => unknown> = {};
  const handlers = guiNiwaHandlers(gui.features, (method, params) => {
    toServer[method]?.(json(params));
  });
  const call: GuiCall = async (method, params) => {
    const handler = handlers[method];
    if (handler === undefined) throw new Error(`unknown method: ${method}`);
    return json(await handler(json(params)));
  };
  const remote = remoteGuiNiwa(call, (m) => void logs.push(m));
  toServer = remote.handlers;
  return { remote, logs };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("remoteGuiNiwa・guiNiwaHandlers", () => {
  test("クリップボード・URL・コマンドテンプレートをGUIの機能へ届ける", async () => {
    const gui = guiSide();
    const { remote } = connect(gui);
    expect(await remote.niwaApi.clipboard.read()).toBe("copied");
    remote.niwaApi.clipboard.write("hello");
    remote.niwaApi.openLinkExternal("https://example.com");
    remote.niwaApi.openCommandTemplate("deploy");
    await flush();
    expect(gui.calls).toEqual([
      ["write", "hello"],
      ["open", "https://example.com"],
      ["template", "deploy"],
    ]);
  });

  test("select・input・confirmの答えを返し、閉じるまで出すトーストも届ける", async () => {
    const gui = guiSide();
    const { remote } = connect(gui);
    const ui = remote.niwaApi.ui!;
    expect(await ui.select({ prompt: "p", placeholder: "", labels: ["a", "b"] })).toBe(1);
    expect(await ui.input({ prompt: "p", description: "", value: "", placeholder: "" })).toBe(
      "typed",
    );
    expect(await ui.confirm({ title: "t", body: "", destructive: false, confirmLabel: "OK" })).toBe(
      true,
    );
    ui.toast({ title: "t", body: "b", tone: "info", duration: Number.POSITIVE_INFINITY });
    await flush();
    expect(gui.calls.at(-1)).toEqual([
      "toast",
      { title: "t", body: "b", tone: "info", duration: Number.POSITIVE_INFINITY },
    ]);
  });

  test("ダイアログの差し替え・入力の変化・結果が行き来する", async () => {
    const gui = guiSide();
    const { remote } = connect(gui);
    const changes: Array<[UiFormValues, string]> = [];
    const control = remote.niwaApi.ui!.dialog({
      kind: "sheet",
      tree: tree("first"),
      onChange: (values, name) => void changes.push([values, name]),
    });
    await flush();
    const opened = gui.dialogs[0]!;
    expect(opened.request.kind).toBe("sheet");
    expect(opened.request.tree).toEqual(tree("first"));

    control.update(tree("second"));
    opened.request.onChange({ name: "x" }, "name");
    await flush();
    expect(opened.updates).toEqual([tree("second")]);
    expect(changes).toEqual([[{ name: "x" }, "name"]]);

    opened.finish({ action: "ok", values: { name: "x" } });
    expect(await control.result).toEqual({ action: "ok", values: { name: "x" } });
    // 閉じた後の差し替えはGUIへ送らない
    control.update(tree("third"));
    await flush();
    expect(opened.updates).toEqual([tree("second")]);
  });

  test("サーバーから閉じたダイアログはnullで終わる", async () => {
    const gui = guiSide();
    const { remote } = connect(gui);
    const control = remote.niwaApi.ui!.dialog({ kind: "dialog", tree: tree("t"), onChange() {} });
    await flush();
    control.close();
    expect(await control.result).toBeNull();
    expect(gui.dialogs[0]!.closed).toBe(true);
  });

  test("ウィンドウのフォーカスを問い合わせる", async () => {
    const { remote } = connect(guiSide());
    expect(await remote.isWindowFocused("w1" as WindowId)).toBe(true);
    expect(await remote.isWindowFocused("w2" as WindowId)).toBe(false);
  });

  test("GUIが居なければ、答えを待つものは閉じられたものとして返し、出すものはログへ残す", async () => {
    const logs: string[] = [];
    const remote = remoteGuiNiwa(
      async () => {
        throw new GuiUnavailableError();
      },
      (m) => void logs.push(m),
    );
    const ui = remote.niwaApi.ui!;
    expect(await ui.select({ prompt: "p", placeholder: "", labels: [] })).toBeNull();
    expect(await ui.confirm({ title: "t", body: "", destructive: false, confirmLabel: "" })).toBe(
      false,
    );
    expect(await ui.dialog({ kind: "dialog", tree: tree("t"), onChange() {} }).result).toBeNull();
    expect(await remote.isWindowFocused("w1" as WindowId)).toBe(false);
    remote.niwaApi.sendNotification({ title: "t" });
    await flush();
    expect(logs.at(-1)).toBe("gui.notify: no GUI is attached");
    // 読む値が無いので、クリップボードの読み取りだけは失敗させる
    expect(remote.niwaApi.clipboard.read()).rejects.toThrow("no GUI is attached");
  });
});
