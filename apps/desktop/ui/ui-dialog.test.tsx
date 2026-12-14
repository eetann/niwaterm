import { expect, open, test } from "nsh/test";

const OPTIONS = { width: 900, height: 700, platform: "windows" } as const;

test("入力した値をまとめて返し、onChangeでの差し替えでも入力欄を保つ", async () => {
  const app = await open("./fixtures/ui-dialog.tsx", OPTIONS);
  await app.wait(50);
  await app.press("label:Open");
  await app.wait(100);
  expect(app.shows("text:作る")).toBe(true);
  await app.type("text:a", " b");
  await app.wait(100);
  // 1文字ごとに中身を差し替えても、打った文字は同じ入力欄に溜まる
  expect(app.shows("text:changes:a b")).toBe(true);
  expect(app.shows("text:空白は使えません")).toBe(true);
  await app.press("text:ワークツリー");
  await app.press("label:作成");
  await app.wait(100);
  expect(app.shows("text:作る")).toBe(false);
  expect(app.shows('text:result:{"action":"ok","values":{"name":"a b","wt":false}}')).toBe(true);
});

test("キャンセルのボタンはactionをcancelにし、Escはnullで閉じる", async () => {
  const app = await open("./fixtures/ui-dialog.tsx", OPTIONS);
  await app.wait(50);
  await app.press("label:Open");
  await app.wait(100);
  await app.press("label:キャンセル");
  await app.wait(100);
  expect(app.shows('text:result:{"action":"cancel","values":{"name":"a","wt":true}}')).toBe(true);
  await app.press("label:Open");
  await app.wait(100);
  await app.keyboard.press("escape");
  await app.wait(100);
  expect(app.shows("text:result:null")).toBe(true);
});
