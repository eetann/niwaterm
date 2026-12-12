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
