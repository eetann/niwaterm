import { expect, open, test } from "nsh/test";

const OPTIONS = { width: 900, height: 700, platform: "windows" } as const;

test("空の欄があると送らず、埋めてからボタンで送る", async () => {
  const app = await open("./fixtures/template-dialog.tsx", OPTIONS);
  await app.wait(50);
  await app.press("label:貼り付け");
  await app.wait(50);
  expect(app.shows("text:result:none")).toBe(true);
  await app.type("id:template-field-path", "src");
  await app.press("label:貼って実行");
  await app.wait(50);
  expect(app.shows("text:result:run:main:src")).toBe(true);
});

test("プレビューに入力した値がクオートされて出る", async () => {
  const app = await open("./fixtures/template-dialog.tsx", OPTIONS);
  await app.wait(50);
  await app.type("id:template-field-path", "a b");
  await app.wait(50);
  expect(app.shows("text:'a b'")).toBe(true);
  expect(app.shows("text:checkout")).toBe(true);
});

test("Ctrl+Enterで貼り付ける", async () => {
  const app = await open("./fixtures/template-dialog.tsx", OPTIONS);
  await app.wait(50);
  await app.type("id:template-field-path", "x");
  await app.keyboard.press("ctrl+enter");
  await app.wait(50);
  expect(app.shows("text:result:paste:main:x")).toBe(true);
});

test("ダイアログはウィンドウの左上ではなく中央に出る", async () => {
  const app = await open("./fixtures/template-dialog.tsx", OPTIONS);
  await app.wait(50);
  const field = app.layout("id:template-field-path");
  if (!field) throw new Error("入力欄が見つかりません");
  // 幅2xl（672pt）のダイアログが中央にあれば、欄の左端はウィンドウの左端から離れる
  expect(field.x > 80).toBe(true);
  expect(Math.abs(field.x + field.width / 2 - 450) < 80).toBe(true);
});
