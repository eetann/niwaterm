import { createNiwaUi, DEFAULT_TOAST_DURATION_MS, type NiwaUiHost } from "./niwa-ui";
import { describe, expect, test } from "./testing";

function fakeHost(answers: { select?: number | null; input?: string | null; confirm?: boolean }) {
  const calls: unknown[] = [];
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
  };
  return { host, calls };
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
