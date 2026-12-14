import { expect, open, test } from "nsh/test";
import { normalizeUiContent, stackClass, uiContentText } from "./ui-node-model";

const OPTIONS = { width: 900, height: 700, platform: "windows" } as const;

test("文字・バッジ・キー表記・段落の中の太字を描く", async () => {
  const app = await open("./fixtures/ui-node.tsx", OPTIONS);
  await app.wait(50);
  expect(app.shows("text:branch:main")).toBe(true);
  expect(app.shows("text:3")).toBe(true);
  expect(app.shows("text:Ctrl+B")).toBe(true);
  expect(app.shows("text:40%")).toBe(true);
  expect(app.shows("text:before bold after")).toBe(true);
  expect(app.shows("text:42")).toBe(true);
});

test("知らない種類の部品は描かない", async () => {
  const app = await open("./fixtures/ui-node.tsx", OPTIONS);
  await app.wait(50);
  expect(app.shows("text:unknown")).toBe(false);
});

test("ボタンを押すとonClickを呼び、disabledのボタンは呼ばない", async () => {
  const app = await open("./fixtures/ui-node.tsx", OPTIONS);
  await app.wait(50);
  await app.press("label:Run");
  await app.wait(50);
  expect(app.shows("text:result:clicked")).toBe(true);
  await app.press("label:x");
  await app.wait(50);
  expect(app.shows("text:result:icon")).toBe(true);
  // disabledのボタンはテストの操作でも押せない
  let refused = false;
  await app.press("label:Disabled").catch(() => {
    refused = true;
  });
  expect(refused).toBe(true);
  expect(app.shows("text:result:icon")).toBe(true);
});

test("中身が変わると描き直す", async () => {
  const app = await open("./fixtures/ui-node.tsx", OPTIONS);
  await app.wait(50);
  await app.press("label:Switch");
  await app.wait(50);
  expect(app.shows("text:branch:dev")).toBe(true);
  expect(app.shows("text:branch:main")).toBe(false);
});

test("メニューを開いて項目を選ぶとonSelectを呼ぶ", async () => {
  const app = await open("./fixtures/ui-node.tsx", OPTIONS);
  await app.wait(50);
  await app.press("text:menu");
  await app.wait(100);
  await app.press("text:Delete");
  await app.wait(50);
  expect(app.shows("text:result:delete")).toBe(true);
});

test("normalizeUiContentは数値を文字にし、fragmentを開き、知らない種類を知らせて落とす", () => {
  const unknown: string[] = [];
  const content = normalizeUiContent(
    [
      1,
      null,
      false,
      "",
      { $ui: "fragment", props: {}, children: ["a", { $ui: "blink", props: {}, children: [] }] },
      { plain: true },
    ],
    (kind) => unknown.push(kind),
  );
  expect(content).toEqual(["1", "a"]);
  expect(unknown.length).toBe(2);
  expect(unknown[0]).toBe("blink");
});

test("uiContentTextは入れ子の文字をつなぐ", () => {
  expect(
    uiContentText([
      "a",
      { $ui: "text", props: {}, children: ["b", { $ui: "text", props: {}, children: ["c"] }] },
    ]),
  ).toBe("abc");
});

test("stackClassは知らない値を既定に戻し、gapを0.5刻みに丸める", () => {
  expect(stackClass("row", { gap: 1.3, align: "middle" })).toBe(
    "flex-row items-center justify-start gap-1.5",
  );
  expect(stackClass("column", { justify: "between", wrap: true })).toBe(
    "flex-col items-start justify-between flex-wrap",
  );
});
