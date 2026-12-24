import { expect, open, test } from "nsh/test";

const OPTIONS = { width: 600, height: 300, platform: "windows" } as const;

test("ステータスバーは、同じidの部品にrunを足した設定を読み直すと押せるようになる", async () => {
  const app = await open("./fixtures/bars.tsx", OPTIONS);
  await app.wait(50);
  expect(app.shows("text:status")).toBe(true);
  await app.press("label:Reload");
  await app.wait(50);
  await app.press("text:status");
  await app.wait(50);
  expect(app.shows("text:result:status:right-0")).toBe(true);
});

test("ツールバーは、同じidの部品をビルトインから自作へ変えた設定を読み直すと描き直す", async () => {
  const app = await open("./fixtures/bars.tsx", OPTIONS);
  await app.wait(50);
  expect(app.count("label:コマンドパレットを開く")).toBe(1);
  await app.press("label:Reload");
  await app.wait(50);
  expect(app.count("label:コマンドパレットを開く")).toBe(0);
  await app.press("text:custom");
  await app.wait(50);
  expect(app.shows("text:result:toolbar:right-0")).toBe(true);
});
