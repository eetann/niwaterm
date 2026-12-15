import { expect, open, test } from "nsh/test";

type TestApp = Awaited<ReturnType<typeof open>>;

/** タブが1つのタイルは既定（appearance.tabBarが"auto"）でタブバーを隠すので、上端へマウスを寄せて出す */
async function revealTabBar(app: TestApp, nth = 0): Promise<void> {
  await app.hover(`id:tab-bar-reveal-edge >> nth=${nth}`);
  await app.wait(150);
}

test("タイルを分割するとタブバーが2つ並ぶ", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600, platform: "windows" });
  await app.wait(50);
  const tabs = app.texts().filter((t) => t.startsWith("tab-"));
  expect(tabs.length).toBe(2);
});

test("タブバーの＋で同じタイルに新しいタブを開く", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600, platform: "windows" });
  await app.wait(50);
  await revealTabBar(app);
  await app.press("label:新しいタブ >> nth=0");
  await app.wait(50);
  expect(app.texts().filter((t) => t.startsWith("tab-")).length).toBe(3);
});

test("タブの×で閉じると、最後のタブだったタイルも消える", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600, platform: "windows" });
  await app.wait(50);
  await revealTabBar(app);
  await app.press("label:タブを閉じる >> nth=0");
  await app.wait(50);
  expect(app.texts().filter((t) => t.startsWith("tab-")).length).toBe(1);
});

test("タブの右クリックメニューから名前を変えられる", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600, platform: "windows" });
  await app.wait(50);
  const first = app.texts().find((t) => t.startsWith("tab-"));
  if (!first) throw new Error("タブがありません");
  await app.rightClick(`text:${first}`);
  await app.press("text:名前を変更");
  await app.type("id:rename-tab-input", "-renamed");
  await app.submit("id:rename-tab-input");
  await app.wait(50);
  expect(app.texts().some((t) => t.endsWith("-renamed"))).toBe(true);
});

function tabNames(app: { texts(): string[] }): string[] {
  return app.texts().filter((t) => t.startsWith("tab-"));
}

test("タブの右クリックメニューでズームすると、そのタイルだけが残り、解除で元に戻る", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600, platform: "windows" });
  await app.wait(50);
  const [first, second] = tabNames(app);
  if (!first || !second) throw new Error("タブが2つありません");
  const before = app.layout("label:新しいタブ >> nth=1");
  await app.rightClick(`text:${second}`);
  await app.press("text:ズーム表示");
  await app.wait(50);
  expect(tabNames(app)).toEqual([second]);
  // 分割の後ろ側にあったタイルが、ボードの左上へ広がる
  const zoomed = app.layout("label:新しいタブ");
  if (!before || !zoomed) throw new Error("新しいタブのボタンが見つかりません");
  expect(zoomed.x < before.x || zoomed.y < before.y).toBe(true);

  await app.rightClick(`text:${second}`);
  await app.press("text:ズームを解除");
  await app.wait(50);
  expect(tabNames(app)).toEqual([first, second]);
});

test("タブを押すと、同じタイルの前面のタブが切り替わる", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600, platform: "windows" });
  await app.wait(50);
  const [first] = tabNames(app);
  if (!first) throw new Error("タブがありません");
  const activeColor = app.spanStyle(`text:${first}`).color;
  await revealTabBar(app);
  await app.press("label:新しいタブ >> nth=0");
  await app.wait(50);
  // 新しいタブが前面になり、元のタブは背面の色になる
  const added = tabNames(app).find(
    (t) => t !== first && app.spanStyle(`text:${t}`).color === activeColor,
  );
  if (!added) throw new Error("新しいタブが前面になっていません");
  expect(app.spanStyle(`text:${first}`).color).not.toBe(activeColor);

  await app.press(`text:${first}`);
  await app.wait(50);
  expect(app.spanStyle(`text:${first}`).color).toBe(activeColor);
  expect(app.spanStyle(`text:${added}`).color).not.toBe(activeColor);
});

test("タブバーのボタンにポインタを載せると、何をするかのツールチップが出る", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600, platform: "windows" });
  await app.wait(50);
  expect(app.texts()).not.toContain("新しいタブ");
  await revealTabBar(app);
  await app.hover("label:新しいタブ >> nth=0");
  await app.waitFor("text:新しいタブ");
  expect(app.texts()).toContain("新しいタブ");
});

test("タブが1つのタイルのタブバーは隠れていて、上端へマウスを寄せると出る", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600, platform: "windows" });
  await app.wait(50);
  expect(app.viewStyle("label:新しいタブ >> nth=0")?.effectiveOpacity).toBe(0);
  await revealTabBar(app);
  expect(app.viewStyle("label:新しいタブ >> nth=0")?.effectiveOpacity).toBe(1);
  await app.press("label:新しいタブ >> nth=0");
  await app.wait(50);
  // タブが2つになったタイルはタブバーを常に出す
  await app.press("label:新しいタブ >> nth=0");
  await app.wait(50);
  expect(tabNames(app).length).toBe(4);
});

test("名前の入力欄のダイアログは、ウィンドウの左上ではなく中央に出る", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600, platform: "windows" });
  await app.wait(50);
  const [first] = tabNames(app);
  if (!first) throw new Error("タブがありません");
  await app.rightClick(`text:${first}`);
  await app.press("text:名前を変更");
  await app.waitFor("id:rename-tab-input");
  const input = app.layout("id:rename-tab-input");
  if (!input) throw new Error("名前の入力欄が見つかりません");
  const centerX = input.x + input.width / 2;
  const centerY = input.y + input.height / 2;
  expect(Math.abs(centerX - 400) < 40).toBe(true);
  expect(Math.abs(centerY - 300) < 80).toBe(true);
});

test("タイルの境目をドラッグすると、離す前からタイルの大きさが追従する", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600, platform: "windows" });
  await app.wait(50);
  expect(app.count("id:tile-divider")).toBe(1);
  const before = app.layout("id:tile-divider");
  if (!before) throw new Error("境目が見つかりません");
  await app.dragAndHold("id:tile-divider", { y: 100 });
  await app.wait(100);
  const during = app.layout("id:tile-divider");
  expect((during?.y ?? 0) - before.y).toBeGreaterThan(60);
  await app.drop();
  await app.wait(50);
  const after = app.layout("id:tile-divider");
  expect(Math.abs((after?.y ?? 0) - before.y - 100) < 15).toBe(true);
});

test("タイルの境目は、タイルが狭くなりすぎる所までは動かない", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600, platform: "windows" });
  await app.wait(50);
  await app.drag("id:tile-divider", { y: -1000 });
  await app.wait(50);
  const divider = app.layout("id:tile-divider");
  expect((divider?.y ?? 0) > 60).toBe(true);
});

test("タブを別のタイルの中央へドラッグすると、ハイライトが出て、離すとそのタイルへ移る", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600, platform: "windows" });
  await app.wait(50);
  await revealTabBar(app);
  await app.hover("id:tab-item >> nth=0");
  await app.dragAndHold("id:tab-item >> nth=0", { x: 350, y: 420 });
  await app.wait(100);
  expect(app.count("id:tab-drop-highlight")).toBe(1);
  await app.drop();
  await app.wait(100);
  expect(app.count("id:tab-drop-highlight")).toBe(0);
  // 元のタイルはタブが無くなって消え、移った先のタイルにタブが2つ並ぶ
  expect(app.count("id:tile-divider")).toBe(0);
  expect(tabNames(app).length).toBe(2);
});

test("タブを別のタイルの右端へドラッグして離すと、そのタイルを左右に分けて置く", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600, platform: "windows" });
  await app.wait(50);
  await revealTabBar(app);
  await app.hover("id:tab-item >> nth=0");
  await app.dragAndHold("id:tab-item >> nth=0", { x: 720, y: 420 });
  await app.wait(100);
  const highlight = app.layout("id:tab-drop-highlight");
  if (!highlight) throw new Error("ハイライトが出ていません");
  // 右半分を塗る
  expect(highlight.x > 300).toBe(true);
  await app.drop();
  await app.wait(100);
  const divider = app.layout("id:tile-divider");
  if (!divider) throw new Error("境目がありません");
  // 左右の分割の境目は縦に長い
  expect(divider.height > divider.width).toBe(true);
});

test("名前の入力欄は1回のEscで閉じる", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600, platform: "windows" });
  await app.wait(50);
  const [first] = tabNames(app);
  if (!first) throw new Error("タブがありません");
  await app.rightClick(`text:${first}`);
  await app.press("text:名前を変更");
  await app.waitFor("id:rename-tab-input");
  await app.type("id:rename-tab-input", "x");
  await app.keyboard.press("Escape");
  await app.wait(50);
  expect(app.count("id:rename-tab-input")).toBe(0);
  expect(tabNames(app)).toContain(first);
});

test("名前の入力欄はキャンセルのボタンで変えずに閉じ、確定のボタンで変える", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600, platform: "windows" });
  await app.wait(50);
  const [first] = tabNames(app);
  if (!first) throw new Error("タブがありません");
  const openRename = async () => {
    await app.rightClick(`text:${first}`);
    await app.press("text:名前を変更");
    await app.waitFor("id:rename-tab-input");
  };
  await openRename();
  await app.type("id:rename-tab-input", "-cancel");
  await app.press("id:prompt-cancel");
  await app.wait(50);
  expect(app.count("id:rename-tab-input")).toBe(0);
  expect(tabNames(app)).toContain(first);
  await openRename();
  await app.type("id:rename-tab-input", "-ok");
  await app.press("id:prompt-ok");
  await app.wait(50);
  expect(app.count("id:rename-tab-input")).toBe(0);
  expect(app.texts().some((t) => t.endsWith("-ok"))).toBe(true);
});

test("タブバー右端のボタンで、そのタイルを左右・上下に分割できる", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600, platform: "windows" });
  await app.wait(50);
  await revealTabBar(app);
  await app.press("id:tab-bar-split-vertical >> nth=0");
  await app.wait(50);
  expect(tabNames(app).length).toBe(3);
  await revealTabBar(app);
  await app.press("id:tab-bar-split-horizontal >> nth=0");
  await app.wait(50);
  expect(tabNames(app).length).toBe(4);
});

test("タブバー右端のズームボタンで、そのタイルだけを出し、もう一度押すと戻る", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600, platform: "windows" });
  await app.wait(50);
  const [first, second] = tabNames(app);
  if (!first || !second) throw new Error("タブが2つありません");
  await revealTabBar(app, 1);
  await app.press("id:tab-bar-zoom >> nth=1");
  await app.wait(50);
  expect(tabNames(app)).toEqual([second]);
  await revealTabBar(app);
  await app.press("id:tab-bar-zoom >> nth=0");
  await app.wait(50);
  expect(tabNames(app)).toEqual([first, second]);
});

test("端末のタブには種類のアイコンを出す", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600, platform: "windows" });
  await app.wait(50);
  expect(app.count("id:tab-glyph")).toBe(2);
  expect(app.count("id:tab-agent-working")).toBe(0);
});
