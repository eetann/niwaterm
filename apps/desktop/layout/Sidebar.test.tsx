import { expect, open, test } from "nsh/test";

test("サイドバーにBoardが並び、右クリックメニューから名前を変えられる", async () => {
  const app = await open("./fixtures/sidebar.tsx", {
    width: 900,
    height: 600,
    platform: "windows",
  });
  await app.wait(50);
  expect(app.count("id:sidebar-board")).toBe(2);
  await app.rightClick("id:sidebar-board >> nth=0");
  await app.press("text:名前を変更");
  await app.clear("id:rename-board-input");
  await app.type("id:rename-board-input", "renamed-board");
  await app.submit("id:rename-board-input");
  await app.wait(50);
  expect(app.shows("text:renamed-board")).toBe(true);
});

test("既定のツールバーのボタンでコマンドパレットを頼む", async () => {
  const app = await open("./fixtures/sidebar.tsx", {
    width: 900,
    height: 600,
    platform: "windows",
  });
  await app.wait(50);
  expect(app.count("id:sidebar-toolbar")).toBe(1);
  await app.press("label:コマンドパレットを開く");
  await app.wait(50);
  expect(app.shows("text:action:command-palette")).toBe(true);
});

test("Boardの右クリックの起動時レイアウトから、確かめてプリセットを適用し紐づける", async () => {
  const app = await open("./fixtures/sidebar.tsx", {
    width: 900,
    height: 600,
    platform: "windows",
  });
  app.onDialog(() => "適用");
  await app.wait(50);
  await app.rightClick("id:sidebar-board >> nth=0");
  await app.press("text:起動時レイアウト");
  await app.wait(100);
  await app.press("text:empty");
  await app.wait(100);
  expect(app.dialogs()[0]).toMatchObject({ title: "レイアウト「empty」を適用しますか？" });
  expect(app.shows("text:startup:empty")).toBe(true);
});

test("Boardの右クリックから起動時にコマンドを再実行するかを切り替える", async () => {
  const app = await open("./fixtures/sidebar.tsx", {
    width: 900,
    height: 600,
    platform: "windows",
  });
  await app.wait(50);
  expect(app.shows("text:resume:default")).toBe(true);
  await app.rightClick("id:sidebar-board >> nth=0");
  await app.press("text:起動時にコマンドを再実行");
  await app.wait(50);
  await app.press("text:再実行しない");
  await app.wait(50);
  expect(app.shows("text:resume:false")).toBe(true);
});

test("サイドバーの右端の境目をドラッグすると、離したところで幅が変わる", async () => {
  const app = await open("./fixtures/sidebar.tsx", { width: 900, height: 600 });
  expect(app.texts()).toContain("width:208");
  await app.drag("id:sidebar-resizer", { x: 60 });
  await app.wait(50);
  expect(app.texts()).toContain("width:268");
  expect(app.layout("id:sidebar-resizer")?.width).toBeGreaterThan(0);
});
