import { Dialog, Input, type NiwaUiDialogResult, Text } from "@niwaterm/config";
import {
  createNiwaUi,
  DEFAULT_TOAST_DURATION_MS,
  type NiwaUiDialogRequest,
  type NiwaUiHost,
} from "./niwa-ui";
import { describe, expect, test } from "./testing";

function fakeHost(answers: { select?: number | null; input?: string | null; confirm?: boolean }) {
  const calls: unknown[] = [];
  const dialogs: { request: NiwaUiDialogRequest; finish(v: NiwaUiDialogResult | null): void }[] =
    [];
  const host: NiwaUiHost = {
    select: async (r) => {
      calls.push(["select", r]);
      return answers.select ?? null;
    },
    input: async (r) => {
      calls.push(["input", r]);
      return answers.input ?? null;
    },
    confirm: async (r) => {
      calls.push(["confirm", r]);
      return answers.confirm ?? false;
    },
    toast: (r) => calls.push(["toast", r]),
    dialog: (r) => {
      calls.push(["dialog", r.kind, r.tree]);
      let finish: (v: NiwaUiDialogResult | null) => void = () => {};
      const result = new Promise<NiwaUiDialogResult | null>((resolve) => (finish = resolve));
      dialogs.push({ request: r, finish });
      return {
        result,
        update: (tree) => calls.push(["update", tree]),
        close: () => finish(null),
      };
    },
  };
  return { host, calls, dialogs };
}

describe("createNiwaUi", () => {
  test("selectは表示名だけを渡し、選ばれた位置の元の値を返す", async () => {
    const { host, calls } = fakeHost({ select: 1 });
    const ui = createNiwaUi(host, () => {});
    const items = [{ name: "a" }, { name: "b" }];
    const picked = await ui.select(items, { prompt: "選ぶ", format: (i) => i.name });
    expect(picked).toBe(items[1]);
    expect(calls).toEqual([
      ["select", { prompt: "選ぶ", placeholder: "絞り込む...", labels: ["a", "b"] }],
    ]);
  });

  test("selectのformatは、呼んだ処理へ戻ってから呼ぶ（設定VMへ入り直さない）", async () => {
    const { host } = fakeHost({ select: 0 });
    const ui = createNiwaUi(host, () => {});
    let called = false;
    const pending = ui.select(["a"], {
      format: (i) => {
        called = true;
        return i;
      },
    });
    expect(called).toBe(false);
    expect(await pending).toBe("a");
    expect(called).toBe(true);
  });

  test("selectはformatが無ければ文字にし、閉じたら・候補が空ならnull", async () => {
    const { host, calls } = fakeHost({ select: null });
    const ui = createNiwaUi(host, () => {});
    expect(await ui.select(["x", 2, { k: 1 }])).toBeNull();
    expect((calls[0] as [string, { labels: string[] }])[1].labels).toEqual(["x", "2", '{"k":1}']);
    expect(await ui.select([])).toBeNull();
    expect(calls).toHaveLength(1);
  });

  test("input・confirmは省いた値を既定で埋める", async () => {
    const { host, calls } = fakeHost({ input: "", confirm: true });
    const ui = createNiwaUi(host, () => {});
    expect(await ui.input({ default: "main" })).toBe("");
    expect(await ui.confirm({ title: "消す？", tone: "destructive" })).toBe(true);
    expect(calls).toEqual([
      ["input", { prompt: "", description: "", value: "main", placeholder: "" }],
      ["confirm", { title: "消す？", body: "", destructive: true, confirmLabel: "実行" }],
    ]);
  });

  test("toastは知らないtone・不正なdurationを既定に戻す", () => {
    const { host, calls } = fakeHost({});
    const ui = createNiwaUi(host, () => {});
    ui.toast({ title: "t", tone: "nope" as never, duration: -1 });
    ui.toast({ title: "t", body: "b", tone: "success", duration: Infinity });
    expect(calls).toEqual([
      ["toast", { title: "t", body: "", tone: "default", duration: DEFAULT_TOAST_DURATION_MS }],
      ["toast", { title: "t", body: "b", tone: "success", duration: Infinity }],
    ]);
  });

  test("hostが無ければ何も出さず、答えなしで返して知らせる", async () => {
    const logs: string[] = [];
    const ui = createNiwaUi(undefined, (m) => logs.push(m));
    expect(await ui.select(["a"])).toBeNull();
    expect(await ui.input()).toBeNull();
    expect(await ui.confirm({ title: "x" })).toBe(false);
    ui.toast({ title: "x" });
    expect(logs).toHaveLength(4);
  });
});

describe("niwa.ui.dialog", () => {
  test("外枠でない木は外枠に包み、updateも包んで渡す", () => {
    const { host, calls } = fakeHost({});
    const ui = createNiwaUi(host, () => {});
    const handle = ui.sheet(Text("x"));
    handle.update(Input({ name: "q" }));
    expect(calls).toEqual([
      ["dialog", "sheet", { $ui: "sheet", props: {}, children: [Text("x")] }],
      ["update", { $ui: "sheet", props: {}, children: [Input({ name: "q" })] }],
    ]);
    const tree = Dialog({ title: "t" }, Text("y"));
    ui.dialog(tree);
    expect(calls[2]).toEqual(["dialog", "dialog", tree]);
  });

  test("onChangeの失敗は知らせて握る", async () => {
    const { host, dialogs } = fakeHost({});
    const logs: string[] = [];
    const ui = createNiwaUi(host, (m) => logs.push(m));
    const seen: unknown[] = [];
    ui.dialog(Dialog(), {
      onChange: (values, name) => {
        seen.push([values, name]);
        throw new Error("boom");
      },
    });
    dialogs[0]?.request.onChange({ q: "a" }, "q");
    expect(seen).toEqual([[{ q: "a" }, "q"]]);
    expect(logs[0]).toContain("boom");
  });

  test("設定VM向けの窓口は番号でハンドルを操り、閉じたら番号を忘れる", async () => {
    const { host, calls, dialogs } = fakeHost({});
    const ui = createNiwaUi(host, () => {});
    const id = ui.__dialog.open("dialog", Dialog(), undefined);
    const result = ui.__dialog.result(id);
    ui.__dialog.update(id, Dialog({ title: "2" }));
    dialogs[0]?.finish({ action: "ok", values: { q: "x" } });
    expect(await result).toEqual({ action: "ok", values: { q: "x" } });
    expect(calls[1]).toEqual(["update", Dialog({ title: "2" })]);
    await Promise.resolve();
    expect(await ui.__dialog.result(id)).toBeNull();
  });

  test("hostが無ければnullで終わるハンドルを返す", async () => {
    const ui = createNiwaUi(undefined, () => {});
    expect(await ui.dialog(Dialog()).result).toBeNull();
  });
});
