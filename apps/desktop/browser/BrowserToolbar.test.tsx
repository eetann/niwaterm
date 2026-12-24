import { expect, open, test } from "nsh/test";

const OPTIONS = { width: 600, height: 200, platform: "windows" } as const;

test("再読み込みボタンは、そのまま押すと再読み込み、Shiftを押しながら押すとスーパーリロードになる", async () => {
  const app = await open("./fixtures/toolbar.tsx", OPTIONS);
  await app.wait(50);
  await app.press("id:browser-reload");
  await app.wait(50);
  expect(app.shows("text:result:reload")).toBe(true);

  await app.keyboard.down("shift");
  await app.press("id:browser-reload");
  await app.keyboard.up("shift");
  await app.wait(50);
  expect(app.shows("text:result:hard-reload")).toBe(true);
});
