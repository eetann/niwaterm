import { describe, expect, test } from "./testing";
import { buildBrowserDragShimScript } from "./browser-drag-shim";

type Listener = (e: FakeEvent) => void;

interface FakeEvent {
  type: string;
  defaultPrevented: boolean;
  preventDefault(): void;
  stopImmediatePropagation(): void;
  [key: string]: unknown;
}

/** 本物のドラッグでページへ渡るDataTransfer。dragstartの間はdropEffect・effectAllowedを書き換えられる */
class FakeDataTransfer {
  private items = new Map<string, string>();
  dropEffect = "none";
  effectAllowed = "uninitialized";
  get types(): string[] {
    return [...this.items.keys()];
  }
  setData(type: string, data: string) {
    this.items.set(type, data);
  }
  getData(type: string): string {
    return this.items.get(type) ?? "";
  }
}

/**
 * `new DataTransfer()`で作ったもの。Chromiumはドラッグ用ではないDataTransferへの
 * dropEffect・effectAllowedの代入を捨てるので、それに合わせて常に"none"を返す
 */
class ConstructedDataTransfer extends FakeDataTransfer {
  constructor() {
    super();
    Object.defineProperty(this, "dropEffect", {
      configurable: true,
      get: () => "none",
      set: () => {},
    });
    Object.defineProperty(this, "effectAllowed", {
      configurable: true,
      get: () => "none",
      set: () => {},
    });
  }
}

class FakeElement {
  readonly nodeType = 1;
  readonly style: Record<string, string> = {};
  textContent = "";
  private listeners = new Map<string, Listener[]>();
  children: FakeElement[] = [];
  constructor(
    readonly name: string,
    private readonly log: string[],
  ) {}
  addEventListener(type: string, fn: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  dispatchEvent(e: FakeEvent) {
    this.log.push(`${e.type}@${this.name}`);
    for (const fn of this.listeners.get(e.type) ?? []) fn(e);
    return !e.defaultPrevented;
  }
  getBoundingClientRect() {
    return { left: 10, top: 20, width: 100, height: 30 };
  }
  cloneNode() {
    return new FakeElement(`${this.name}-ghost`, this.log);
  }
  removeAttribute() {}
  appendChild(child: FakeElement) {
    this.children.push(child);
  }
  remove() {
    this.removed = true;
  }
  removed = false;
}

function fakeEvent(type: string, init: Record<string, unknown> = {}): FakeEvent {
  const e: FakeEvent = {
    type,
    defaultPrevented: false,
    preventDefault() {
      e.defaultPrevented = true;
    },
    stopImmediatePropagation() {
      e["stopped"] = true;
    },
    ...init,
  };
  return e;
}

/** スクリプトが触るwindow・documentを模したもの。座標のx（0〜99がa、100以上がb）で下の要素が決まる */
function createFakePage() {
  const log: string[] = [];
  const winListeners = new Map<string, Listener[]>();
  const source = new FakeElement("source", log);
  const a = new FakeElement("a", log);
  const b = new FakeElement("b", log);
  const body = new FakeElement("body", log);
  const head = new FakeElement("head", log);
  const timers: (() => void)[] = [];
  const win: Record<string, unknown> = {
    addEventListener(type: string, fn: Listener) {
      winListeners.set(type, [...(winListeners.get(type) ?? []), fn]);
    },
    DataTransfer: ConstructedDataTransfer,
    DragEvent: function DragEvent(this: unknown, type: string, init: Record<string, unknown>) {
      return fakeEvent(type, init);
    },
  };
  const doc = {
    body,
    head,
    documentElement: body,
    elementFromPoint: (x: number) => (x < 100 ? a : b),
    createElement: (name: string) => new FakeElement(name, log),
  };
  const run = () =>
    new Function(
      "window",
      "document",
      "Element",
      "setInterval",
      "clearInterval",
      buildBrowserDragShimScript(),
    )(
      win,
      doc,
      FakeElement,
      (fn: () => void) => timers.push(fn),
      () => {},
    );
  /** windowまで上がってきたイベントを、capture phase・bubble phaseの順にwindowのリスナへ渡す */
  const toWindow = (e: FakeEvent) => {
    for (const fn of winListeners.get(e.type) ?? []) fn(e);
    return e;
  };
  /** 本物のdragstart。要素のハンドラ（ページ側）の後でwindowへ上がる */
  const dragstart = (setup: (dt: FakeDataTransfer) => void) => {
    const dt = new FakeDataTransfer();
    const e = fakeEvent("dragstart", {
      dataTransfer: dt,
      target: source,
      clientX: 15,
      clientY: 25,
    });
    setup(dt);
    return toWindow(e);
  };
  const mouse = (type: string, x: number, buttons = 1) =>
    toWindow(fakeEvent(type, { clientX: x, clientY: 0, buttons }));
  return { run, log, source, a, b, head, body, dragstart, mouse, toWindow, timers };
}

describe("buildBrowserDragShimScript", () => {
  test("dragstartでOSのドラッグを取り消し、移動と離した位置からdragenter・dragover・drop・dragendを撃つ", () => {
    const page = createFakePage();
    page.run();
    const dropped: { data: string; effect: string }[] = [];
    page.b.addEventListener("dragover", (e) => {
      e.preventDefault();
      (e["dataTransfer"] as FakeDataTransfer).dropEffect = "move";
    });
    page.b.addEventListener("drop", (e) => {
      e.preventDefault();
      const dt = e["dataTransfer"] as FakeDataTransfer;
      dropped.push({ data: dt.getData("text/plain"), effect: dt.dropEffect });
    });
    let endEffect = "";
    page.source.addEventListener("dragend", (e) => {
      endEffect = (e["dataTransfer"] as FakeDataTransfer).dropEffect;
    });

    const start = page.dragstart((dt) => {
      dt.effectAllowed = "move";
      dt.setData("text/plain", "TASK-1");
    });
    expect(start.defaultPrevented).toBe(true);

    page.mouse("mousemove", 50);
    page.mouse("mousemove", 150);
    const up = page.mouse("mouseup", 150, 0);

    expect(page.log.filter((l) => !l.endsWith("ghost"))).toEqual([
      "drag@source",
      "dragenter@a",
      "dragover@a",
      "drag@source",
      "dragenter@b",
      "dragleave@a",
      "dragover@b",
      "drag@source",
      "dragover@b",
      "drop@b",
      "dragend@source",
    ]);
    expect(dropped).toEqual([{ data: "TASK-1", effect: "move" }]);
    expect(endEffect).toBe("move");
    // ドラッグ中のマウスはページへ渡さない
    expect(up["stopped"]).toBe(true);
  });

  test("dragoverを取り消さない場所で離したらdropを撃たず、dragleaveとdropEffect=noneのdragendで終わる", () => {
    const page = createFakePage();
    page.run();
    let endEffect = "";
    page.source.addEventListener("dragend", (e) => {
      endEffect = (e["dataTransfer"] as FakeDataTransfer).dropEffect;
    });
    page.dragstart((dt) => dt.setData("text/plain", "x"));
    page.mouse("mousemove", 50);
    page.mouse("mouseup", 50, 0);
    expect(page.log).not.toContain("drop@a");
    expect(page.log.slice(-2)).toEqual(["dragleave@a", "dragend@source"]);
    expect(endEffect).toBe("none");
  });

  test("Escで取り消すとdropを撃たずに終わり、以降のマウスはページへそのまま渡す", () => {
    const page = createFakePage();
    page.run();
    page.b.addEventListener("dragover", (e) => e.preventDefault());
    page.dragstart((dt) => dt.setData("text/plain", "x"));
    page.mouse("mousemove", 150);
    const esc = page.toWindow(fakeEvent("keydown", { key: "Escape" }));
    expect(esc.defaultPrevented).toBe(true);
    expect(page.log.slice(-2)).toEqual(["dragleave@b", "dragend@source"]);
    const after = page.mouse("mouseup", 150, 0);
    expect(after["stopped"]).toBeUndefined();
    expect(page.log).not.toContain("drop@b");
  });

  test("ボタンが離れたままのmousemoveが来たら（ウィンドウの外で離した等）取り消す", () => {
    const page = createFakePage();
    page.run();
    page.dragstart((dt) => dt.setData("text/plain", "x"));
    page.mouse("mousemove", 50);
    page.mouse("mousemove", 60, 0);
    expect(page.log.at(-1)).toBe("dragend@source");
  });

  test("ページがdragstartを取り消したら何もしない", () => {
    const page = createFakePage();
    page.run();
    const e = fakeEvent("dragstart", {
      dataTransfer: new FakeDataTransfer(),
      target: page.source,
      defaultPrevented: true,
    });
    page.toWindow(e);
    const move = page.mouse("mousemove", 50);
    expect(move["stopped"]).toBeUndefined();
    expect(page.log).toEqual([]);
  });

  test("止まっていてもdragoverを撃ち直し、終わったら写しとカーソルのstyleを片付ける", () => {
    const page = createFakePage();
    page.run();
    page.dragstart((dt) => dt.setData("text/plain", "x"));
    page.mouse("mousemove", 50);
    const before = page.log.length;
    for (const tick of page.timers) tick();
    expect(page.log.slice(before)).toEqual(["drag@source", "dragover@a"]);
    const ghost = page.body.children[0];
    const cursor = page.head.children[0];
    page.mouse("mouseup", 50, 0);
    expect(ghost?.removed).toBe(true);
    expect(cursor?.removed).toBe(true);
  });

  test("2回流しても二重に入らない", () => {
    const page = createFakePage();
    page.run();
    page.run();
    page.dragstart((dt) => dt.setData("text/plain", "x"));
    page.mouse("mousemove", 50);
    expect(page.log.filter((l) => l === "dragenter@a")).toHaveLength(1);
  });
});
