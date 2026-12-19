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

test("誤りのあるプリセットは起動時レイアウトのメニューで印が付き、選ぶと適用せず誤りを見せる", async () => {
  const app = await open("./fixtures/sidebar.tsx", {
    width: 900,
    height: 600,
    platform: "windows",
  });
  await app.wait(50);
  await app.rightClick("id:sidebar-board >> nth=0");
  await app.press("text:起動時レイアウト");
  await app.wait(100);
  expect(app.count("id:sidebar-layout-error")).toBe(1);
  await app.press("text:broken");
  await app.wait(100);
  expect(app.shows("text:レイアウト「broken」を開けません")).toBe(true);
  expect(app.texts().some((t) => t.includes("at most 1 tab may set focus:true"))).toBe(true);
  expect(app.count("id:confirm-cancel")).toBe(0);
  await app.press("id:confirm-ok");
  await app.wait(50);
  expect(app.shows("text:レイアウト「broken」を開けません")).toBe(false);
  expect(app.shows("text:startup:none")).toBe(true);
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

test("ズーム中・起動時レイアウトに紐づけたBoardにはアイコンが付く", async () => {
  const app = await open("./fixtures/sidebar-status.tsx", { width: 900, height: 600 });
  await app.wait(50);
  expect(app.count("id:sidebar-workspace")).toBe(2);
  expect(app.count("id:sidebar-board-zoomed")).toBe(1);
  expect(app.count("id:sidebar-board-startup")).toBe(1);
});

test("エージェントが作業中のスピナーは、アプリが前面にいる間だけ回る", async () => {
  const app = await open("./fixtures/sidebar-status.tsx", { width: 900, height: 600 });
  await app.wait(50);
  expect(app.count("id:sidebar-agent-spinner")).toBe(1);
  await app.setLifecycle("inactive");
  expect(app.count("id:sidebar-agent-spinner")).toBe(0);
  expect(app.count("id:sidebar-agent-spinner-paused")).toBe(1);
  await app.setLifecycle("active");
  expect(app.count("id:sidebar-agent-spinner")).toBe(1);
});

test("ワークスペースはそれぞれ枠の面になり、フォーカス中のワークスペースの面だけ目立たせる", async () => {
  const app = await open("./fixtures/sidebar-status.tsx", { width: 900, height: 600 });
  await app.wait(50);
  expect(app.count("id:sidebar-workspace-card-active")).toBe(1);
  expect(app.count("id:sidebar-workspace-card")).toBe(1);
  // 面どうしの間は空ける
  const first = app.layout("id:sidebar-workspace-card-active");
  const second = app.layout("id:sidebar-workspace-card");
  if (!first || !second) throw new Error("ワークスペースの面が見つかりません");
  expect(second.y).toBeGreaterThan(first.y + first.height);
  await app.press("id:sidebar-workspace >> nth=1");
  await app.wait(50);
  expect(app.count("id:sidebar-workspace-card-active")).toBe(1);
});

test("フォーカス中のワークスペースを折りたたむと、見出しに今いるBoardの名前が出る", async () => {
  const app = await open("./fixtures/sidebar-status.tsx", { width: 900, height: 600 });
  await app.wait(50);
  expect(app.count("id:sidebar-workspace-current-board")).toBe(0);
  await app.press("label:折りたたむ >> nth=0");
  await app.wait(50);
  expect(app.count("id:sidebar-workspace-current-board")).toBe(1);
  // フォーカスしていないワークスペースを折りたたんでも、Board名は出さない
  await app.press("label:展開");
  await app.wait(50);
  await app.press("label:折りたたむ >> nth=1");
  await app.wait(50);
  expect(app.count("id:sidebar-workspace-current-board")).toBe(0);
});

test("ワークスペースの見出しのメニューから新しいワークスペースを作れ、最後の1つは削除できない", async () => {
  const app = await open("./fixtures/sidebar.tsx", { width: 900, height: 600, platform: "macos" });
  await app.wait(50);
  await app.rightClick("id:sidebar-workspace");
  expect(app.enabled("text:ワークスペースを削除")).toBe(false);
  await app.press("text:新しいワークスペース");
  await app.wait(50);
  expect(app.count("id:sidebar-workspace")).toBe(2);
  await app.rightClick("id:sidebar-workspace >> nth=0");
  expect(app.enabled("text:ワークスペースを削除")).toBe(true);
});

test("ワークスペースが1つだけのとき、最後のBoardは削除できない", async () => {
  const app = await open("./fixtures/sidebar.tsx", { width: 900, height: 600, platform: "macos" });
  await app.wait(50);
  await app.rightClick("id:sidebar-board >> nth=0");
  await app.press("text:Boardを削除");
  await app.press("id:confirm-ok");
  await app.wait(50);
  expect(app.count("id:sidebar-board")).toBe(1);
  await app.rightClick("id:sidebar-board");
  expect(app.enabled("text:Boardを削除")).toBe(false);
});

test("Boardを全部閉じたワークスペースには「Boardがありません」が出て、ボタンで作り直せる", async () => {
  const app = await open("./fixtures/sidebar.tsx", { width: 900, height: 600, platform: "macos" });
  await app.wait(50);
  await app.rightClick("id:sidebar-workspace");
  await app.press("text:新しいワークスペース");
  await app.wait(50);
  expect(app.count("id:no-board")).toBe(0);
  // 新しいワークスペースのBoardは1つだけ。他にワークスペースがあるので閉じられる
  await app.rightClick("id:sidebar-board >> nth=2");
  await app.press("text:Boardを削除");
  await app.press("id:confirm-ok");
  await app.wait(50);
  expect(app.count("id:no-board")).toBe(1);
  await app.press("id:no-board-new");
  await app.wait(50);
  expect(app.count("id:no-board")).toBe(0);
  expect(app.count("id:sidebar-board")).toBe(3);
});

test("Boardの行・ワークスペースの見出しをダブルクリックすると名前の入力欄が開く", async () => {
  const app = await open("./fixtures/sidebar.tsx", { width: 900, height: 600 });
  await app.wait(50);
  await app.press("id:sidebar-board >> nth=0");
  await app.press("id:sidebar-board >> nth=0");
  await app.wait(50);
  expect(app.count("id:rename-board-input")).toBe(1);
  await app.press("id:prompt-cancel");
  await app.wait(50);
  await app.press("id:sidebar-workspace");
  await app.press("id:sidebar-workspace");
  await app.wait(50);
  expect(app.count("id:rename-workspace-input")).toBe(1);
});

test("タブの種類のメニューのブラウザに、割り当てたキーが添えてある", async () => {
  const app = await open("./fixtures/sidebar.tsx", {
    width: 900,
    height: 600,
    platform: "windows",
  });
  await app.wait(50);
  await app.hover("id:tab-bar-reveal-edge >> nth=0");
  await app.wait(150);
  await app.press("label:タブの種類を選択");
  await app.wait(50);
  expect(app.shows("text:ブラウザ")).toBe(true);
  expect(app.shows("text:Ctrl+B Shift+T")).toBe(true);
});
