import { expect, open, test } from "nsh/test";

test("タイルを分割するとタブバーが2つ並ぶ", async () => {
  const app = await open("./fixtures/board.tsx", { width: 800, height: 600 });
  await app.wait(50);
  const tabs = app.texts().filter((t) => t.startsWith("tab-"));
  expect(tabs.length).toBe(2);
});
