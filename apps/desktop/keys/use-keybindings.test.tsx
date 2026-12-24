import { expect, open, test } from "nsh/test";

async function tabBars(app: Awaited<ReturnType<typeof open>>): Promise<number> {
  await app.wait(50);
  return app.texts().filter((t) => t.startsWith("tab-")).length;
}

test("prefixの後の2打目でタイルを分割する", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  expect(await tabBars(app)).toBe(1);
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("d");
  expect(await tabBars(app)).toBe(2);
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("shift+d");
  expect(await tabBars(app)).toBe(3);
});

test("ブラウザタブのページから転送されたprefixと2打目でも、タイルを分割する", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await app.press("id:page-prefix");
  await app.press("id:page-d");
  expect(await tabBars(app)).toBe(2);
  // 待ち中にもう一度prefixが来たら（ページがそのまま受け取る）、待ちをやめるだけ
  await app.press("id:page-prefix");
  await app.press("id:page-prefix");
  await app.press("id:page-d");
  expect(await tabBars(app)).toBe(2);
});

test("prefixの後にEscapeを押すと、2打目のキーは効かない", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("escape");
  await app.keyboard.press("d");
  expect(await tabBars(app)).toBe(1);
});

test("prefixの後のtで新しいタブを開く", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("t");
  expect(await tabBars(app)).toBe(2);
});

test("prefixの後のzでフォーカス中のタイルだけを出し、もう一度で戻す", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("d");
  expect(await tabBars(app)).toBe(2);
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("z");
  expect(await tabBars(app)).toBe(1);
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("z");
  expect(await tabBars(app)).toBe(2);
});

test("prefixの後のrでタブの名前の入力欄を開く", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("r");
  await app.wait(50);
  await app.type("id:rename-tab-input", "-key");
  await app.submit("id:rename-tab-input");
  await app.wait(50);
  expect(app.texts().some((t) => t.endsWith("-key"))).toBe(true);
});

test("prefixの後の`でポップアップを開き、閉じるボタンで閉じる", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("`");
  await app.wait(50);
  await app.press("label:ポップアップを閉じる");
  await app.wait(50);
  await expect(app.press("label:ポップアップを閉じる")).rejects.toMatchObject({
    code: "ERR_NSH_TEST_NOT_FOUND",
  });
});

test("ポップアップの最小化ボタンで隠し、prefixの後の`でもう一度出す", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("`");
  await app.wait(50);
  await app.press("label:最小化");
  await app.wait(50);
  await expect(app.press("label:最小化")).rejects.toMatchObject({
    code: "ERR_NSH_TEST_NOT_FOUND",
  });
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("`");
  await app.wait(50);
  await app.press("label:ポップアップを閉じる");
});

test("ポップアップのタブへ昇格ボタンで、フォーカス中のタイルのタブにする", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("`");
  await app.wait(50);
  await app.press("label:タブへ昇格");
  await app.wait(50);
  await expect(app.press("label:タブへ昇格")).rejects.toMatchObject({
    code: "ERR_NSH_TEST_NOT_FOUND",
  });
  // タイルのタブが2つになり、タブバーに2つの名前が並ぶ
  expect(await tabBars(app)).toBe(2);
});

test("prefixの後の:でコマンドパレットを開き、絞り込んで選んだコマンドを行う", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("shift+;");
  await app.wait(50);
  await app.type("label:コマンド", "split tile vertically");
  await app.wait(50);
  await app.keyboard.press("enter");
  await app.wait(50);
  expect(await tabBars(app)).toBe(2);
  // 選んだら閉じる
  expect(app.shows("label:コマンドパレット")).toBe(false);
});

test("コマンドパレットはEscapeで何もせずに閉じる", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("shift+;");
  await app.wait(50);
  expect(app.shows("label:コマンドパレット")).toBe(true);
  await app.keyboard.press("escape");
  await app.wait(50);
  expect(app.shows("label:コマンドパレット")).toBe(false);
  expect(await tabBars(app)).toBe(1);
});

async function runFromPalette(app: Awaited<ReturnType<typeof open>>, query: string) {
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("shift+;");
  await app.wait(50);
  await app.type("label:コマンド", query);
  await app.wait(50);
  await app.keyboard.press("enter");
  await app.wait(50);
}

test("パレットのBoardの名前を変更で入力欄が開き、確定した名前になる", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await runFromPalette(app, "Rename Board");
  expect(app.shows("label:Boardの名前を変更")).toBe(true);
  await app.type("id:rename-board-input", "work");
  await app.keyboard.press("enter");
  await app.wait(50);
  expect(app.shows("label:Boardの名前を変更")).toBe(false);
  expect(app.shows("text:board:work")).toBe(true);
});

test("パレットではC-n/C-pで候補を上下に移れ、端では反対の端へ回る", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("shift+;");
  await app.wait(50);
  // Rename Tab・Rename Board・Rename Workspaceの順に並ぶ
  await app.type("label:コマンド", "Rename");
  await app.wait(50);
  await app.keyboard.press("ctrl+p");
  await app.keyboard.press("ctrl+n");
  await app.keyboard.press("ctrl+n");
  await app.wait(50);
  await app.keyboard.press("enter");
  await app.wait(50);
  expect(app.shows("label:Boardの名前を変更")).toBe(true);
});

test("Boardの移動先はワークスペースが1つだけなら開かない", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await runFromPalette(app, "Move Board to Workspace");
  expect(app.shows("label:候補")).toBe(false);
});

test("ワークスペースを足すと、Boardの移動先に選べて移せる", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await runFromPalette(app, "New Workspace");
  await runFromPalette(app, "Move Board to Workspace");
  expect(app.shows("label:候補")).toBe(true);
  await app.keyboard.press("enter");
  await app.wait(50);
  expect(app.shows("label:候補")).toBe(false);
  expect(app.shows("text:boards:2+0")).toBe(true);
});

test("パレットから今効いている設定の一覧を開き、Escapeで閉じる", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await runFromPalette(app, "Show Settings");
  expect(app.shows("label:設定")).toBe(true);
  expect(app.shows("text:appearance")).toBe(true);
  await app.keyboard.press("escape");
  await app.wait(50);
  expect(app.shows("label:設定")).toBe(false);
});

test("prefixの後のfでタイルにラベルを出し、ラベルを打つとそのタイルへ移る", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  const focused = async () => {
    await app.wait(50);
    return app.texts().find((t) => t.startsWith("focused:"));
  };
  const first = await focused();
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("d");
  const second = await focused();
  expect(second).not.toBe(first);
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("f");
  await app.wait(50);
  expect(app.texts()).toContain("a");
  expect(app.texts()).toContain("s");
  await app.keyboard.press("a");
  expect(await focused()).toBe(first);
  expect(app.texts()).not.toContain("s");
});

test("ラベルを出している間にEscapeを押すと、どこへも移らずに消える", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("d");
  await app.wait(50);
  const before = app.texts().find((t) => t.startsWith("focused:"));
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("f");
  await app.wait(50);
  expect(app.texts()).toContain("a");
  await app.keyboard.press("escape");
  await app.wait(50);
  expect(app.texts()).not.toContain("a");
  expect(app.texts().find((t) => t.startsWith("focused:"))).toBe(before);
});

test("ポップアップのツールバーを掴んで動かし、角を掴んで大きさを変える", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("`");
  await app.wait(50);
  const geometry = () => {
    const label = app.texts().find((t) => t.startsWith("popup:")) ?? "";
    return label.slice("popup:".length).split(",").map(Number);
  };
  expect(app.texts()).toContain("popup:none");
  await app.drag("id:popup-move-handle", { x: -40, y: -20 });
  await app.wait(50);
  const [x, y, width, height] = geometry();
  expect(x).toBeLessThan(10);
  expect(y).toBeLessThan(10);
  expect(width).toBe(80);
  expect(height).toBe(80);
  await app.drag("id:popup-resize-se", { x: -100, y: -100 });
  await app.wait(50);
  const [x2, y2, width2, height2] = geometry();
  expect(x2).toBe(x);
  expect(y2).toBe(y);
  expect(width2).toBeLessThan(80);
  expect(height2).toBeLessThan(80);
});

test("prefixの後のwでフォーカス中のタイルを閉じる", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("d");
  expect(await tabBars(app)).toBe(2);
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("w");
  expect(await tabBars(app)).toBe(1);
});

test("prefixの後の矢印・hjklで隣のタイルへフォーカスを移す", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  const focused = async () => {
    await app.wait(50);
    return app.texts().find((t) => t.startsWith("focused:"));
  };
  const left = await focused();
  // 左右に分けると、新しい右のタイルへフォーカスが移る
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("d");
  const right = await focused();
  expect(right).not.toBe(left);
  for (const [back, forth] of [
    ["left", "right"],
    ["h", "l"],
  ] as const) {
    await app.keyboard.press("ctrl+b");
    await app.keyboard.press(back);
    expect(await focused()).toBe(left);
    await app.keyboard.press("ctrl+b");
    await app.keyboard.press(forth);
    expect(await focused()).toBe(right);
  }
});

test("コマンドパレットは候補を絞り込んでも上端の位置が変わらない", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("shift+;");
  await app.wait(50);
  // 検索欄はパレットの上端にあるので、その位置で比べる
  const before = app.layout("label:コマンド >> nth=0");
  if (!before) throw new Error("パレットが出ていません");
  expect(before.y).toBeLessThan(200);
  await app.type("label:コマンド", "split tile vertically");
  await app.wait(50);
  expect(app.layout("label:コマンド >> nth=0")?.y).toBe(before.y);
});

/** 2つ目のBoardを作り、パレットからそれを閉じる確認を出す */
async function openCloseBoardConfirm(app: Awaited<ReturnType<typeof open>>) {
  await app.keyboard.press("ctrl+b");
  await app.keyboard.press("c");
  await app.wait(50);
  expect(app.shows("text:boards:2")).toBe(true);
  await runFromPalette(app, "Close Board");
  // OSのダイアログではなく、アプリの確認ダイアログを出す
  expect(app.dialogs()).toHaveLength(0);
  expect(app.shows("label:キャンセル")).toBe(true);
}

test("確認ダイアログはyで実行する", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await openCloseBoardConfirm(app);
  await app.keyboard.press("y");
  await app.wait(50);
  expect(app.shows("label:キャンセル")).toBe(false);
  expect(app.shows("text:boards:1")).toBe(true);
});

test("確認ダイアログはnで何もせずに閉じる", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await openCloseBoardConfirm(app);
  await app.keyboard.press("n");
  await app.wait(50);
  expect(app.shows("label:キャンセル")).toBe(false);
  expect(app.shows("text:boards:2")).toBe(true);
});

test("確認ダイアログはキャンセルにフォーカスがあり、Enterでは実行しない", async () => {
  const app = await open("./fixtures/keys.tsx", { width: 800, height: 600 });
  await openCloseBoardConfirm(app);
  await app.wait(50);
  await app.keyboard.press("enter");
  await app.wait(50);
  expect(app.shows("label:キャンセル")).toBe(false);
  expect(app.shows("text:boards:2")).toBe(true);
});
