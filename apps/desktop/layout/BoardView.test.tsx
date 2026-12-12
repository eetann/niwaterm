import { expect, open, test } from "nsh/test";

test("タイルを分割するとタブバーが2つ並ぶ", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600 });
  await app.wait(50);
  const tabs = app.texts().filter((t) => t.startsWith("tab-"));
  expect(tabs.length).toBe(2);
});

test("タブバーの＋で同じタイルに新しいタブを開く", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600 });
  await app.wait(50);
  await app.press("label:新しいタブ >> nth=0");
  await app.wait(50);
  expect(app.texts().filter((t) => t.startsWith("tab-")).length).toBe(3);
});

test("タブの×で閉じると、最後のタブだったタイルも消える", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600 });
  await app.wait(50);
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
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600 });
  await app.wait(50);
  const [first] = tabNames(app);
  if (!first) throw new Error("タブがありません");
  const activeColor = app.spanStyle(`text:${first}`).color;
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
  await app.hover("label:新しいタブ >> nth=0");
  await app.waitFor("text:新しいタブ");
  expect(app.texts()).toContain("新しいタブ");
});
