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
