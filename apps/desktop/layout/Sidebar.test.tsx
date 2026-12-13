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
  await app.wait(50);
  await app.rightClick("id:sidebar-board >> nth=0");
  await app.press("text:起動時レイアウト");
  await app.wait(100);
  await app.press("text:empty");
  await app.wait(100);
  // OSのダイアログではなく、アプリの確認ダイアログで確かめる
  expect(app.dialogs()).toHaveLength(0);
  expect(app.shows("text:レイアウト「empty」を適用しますか？")).toBe(true);
  expect(app.shows("text:startup:empty")).toBe(false);
  await app.press("id:confirm-ok");
  await app.wait(50);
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

test("Boardの行をドラッグして離すと、その位置へ並び替える", async () => {
  const app = await open("./fixtures/sidebar.tsx", { width: 900, height: 600 });
  await app.wait(50);
  const before = app.texts().find((t) => t.startsWith("order:")) ?? "";
  const [first, second] = before.slice("order:".length).split(",");
  await app.drag("id:sidebar-board >> nth=0", { y: 60 });
  await app.wait(50);
  expect(app.texts()).toContain(`order:${second},${first}`);
  await app.drag("id:sidebar-board >> nth=1", { y: -60 });
  await app.wait(50);
  expect(app.texts()).toContain(`order:${first},${second}`);
});

test("Boardの右クリックからワークツリーを削除すると、ポップアップでCLIを走らせる", async () => {
  const app = await open("./fixtures/sidebar.tsx", { width: 900, height: 600, platform: "macos" });
  await app.wait(50);
  await app.rightClick("id:sidebar-board >> nth=0");
  expect(app.shows("text:ワークツリーを削除")).toBe(false);
  await app.keyboard.press("Escape");
  await app.rightClick("id:sidebar-board >> nth=0");
  await app.press("text:ワークツリーを設定");
  await app.clear("id:board-worktree-input");
  await app.type("id:board-worktree-input", "/tmp/repo/feature-x");
  await app.submit("id:board-worktree-input");
  await app.wait(50);
  await app.rightClick("id:sidebar-board >> nth=0");
  await app.press("text:ワークツリーを削除");
  await app.wait(50);
  expect(app.shows("text:ワークツリー「feature-x」を削除しますか？")).toBe(true);
  // 選択肢はそれぞれの1文字のキーで切り替え、yで実行する
  await app.keyboard.press("f");
  await app.keyboard.press("y");
  await app.wait(50);
  // CLIの名前はアプリ名で変わる（wipはniwa-dev）
  expect(
    app
      .texts()
      .some(
        (t) =>
          t.startsWith("command:/tmp/repo$ niwa") &&
          t.endsWith(" worktree remove --delete-branch --force --cwd 'feature-x' ."),
      ),
  ).toBe(true);
});

test("ワークスペースの見出しの▼で折りたたむとBoardの行が隠れ、もう一度押すと戻る", async () => {
  const app = await open("./fixtures/sidebar.tsx", { width: 900, height: 600 });
  await app.wait(50);
  expect(app.count("id:sidebar-board")).toBe(2);
  await app.press("label:折りたたむ");
  await app.wait(50);
  expect(app.count("id:sidebar-board")).toBe(0);
  // 折りたたんでも、Boardの数は見出しで分かる
  expect(app.shows("text:2")).toBe(true);
  await app.press("label:展開");
  await app.wait(50);
  expect(app.count("id:sidebar-board")).toBe(2);
});

test("Boardの行は状態の点の分だけワークスペースの見出しより右から始まる", async () => {
  const app = await open("./fixtures/sidebar.tsx", { width: 900, height: 600 });
  await app.wait(50);
  const header = app.layout("id:sidebar-workspace");
  const board = app.layout("id:sidebar-board >> nth=0");
  const dot = app.layout("id:sidebar-board-dot >> nth=0");
  if (!header || !board || !dot) throw new Error("見出しかBoardの行が見つかりません");
  expect(board.x).toBeGreaterThan(header.x);
  expect(dot.x).toBeGreaterThan(board.x);
});

test("Boardの行をドラッグしている間は、落とす先に線が出て、離すと消える", async () => {
  const app = await open("./fixtures/sidebar.tsx", { width: 900, height: 600 });
  await app.wait(50);
  expect(app.count("id:sidebar-drop-guide")).toBe(0);
  await app.dragAndHold("id:sidebar-board >> nth=0", { y: 60 });
  await app.wait(50);
  expect(app.count("id:sidebar-drop-guide")).toBe(1);
  // 2つ目のBoardの後ろ（並びの末尾）に引く
  const guide = app.layout("id:sidebar-drop-guide");
  const second = app.layout("id:sidebar-board >> nth=1");
  if (!guide || !second) throw new Error("線か2つ目のBoardが見つかりません");
  expect(guide.y).toBeGreaterThan(second.y);
  await app.drop();
  await app.wait(50);
  expect(app.count("id:sidebar-drop-guide")).toBe(0);
});

test("サイドバーの境目はドラッグしている間も幅が追従し、離すまで幅を保存しない", async () => {
  const app = await open("./fixtures/sidebar.tsx", { width: 900, height: 600 });
  await app.wait(50);
  const before = app.layout("id:sidebar-resizer");
  if (!before) throw new Error("境目が見つかりません");
  await app.dragAndHold("id:sidebar-resizer", { x: 60 });
  await app.wait(100);
  const during = app.layout("id:sidebar-resizer");
  expect((during?.x ?? 0) - before.x).toBeGreaterThan(40);
  expect(app.texts()).toContain("width:208");
  await app.drop();
  await app.wait(50);
  expect(app.texts()).toContain("width:268");
});

test("タイトルバーを隠したWindowsでは、ウィンドウ操作ボタンの分だけタイルを下げる", async () => {
  const app = await open("./fixtures/sidebar.tsx", {
    width: 900,
    height: 600,
    platform: "windows",
  });
  await app.wait(50);
  expect(app.count("id:window-controls-strip")).toBe(0);
  const toolbar = app.layout("id:sidebar-toolbar");
  if (!toolbar) throw new Error("ツールバーがありません");
  await app.press("id:hide-title-bar");
  await app.wait(50);
  const strip = app.layout("id:window-controls-strip");
  if (!strip) throw new Error("帯が出ていません");
  // サイドバーのツールバーと同じ高さで、盤面の上端に並ぶ
  expect(strip.y).toBe(toolbar.y);
  expect(strip.height).toBe(toolbar.height);
});
