import { expect, open, test } from "nsh/test";

const OPTIONS = { width: 900, height: 600, platform: "windows" } as const;

test("接続先が無いときはホストのタブを出さず、末尾の追加ボタンからワークスペースを足せる", async () => {
  const app = await open("./fixtures/sidebar.tsx", OPTIONS);
  await app.wait(50);
  expect(app.count("id:sidebar-host-tabs")).toBe(0);
  const before = app.count("id:sidebar-workspace");
  await app.press("id:sidebar-add");
  await app.press("text:ワークスペースを追加");
  await app.wait(50);
  expect(app.count("id:sidebar-workspace")).toBe(before + 1);
});

test("ホストのタブを押すと表示中のホストが替わり、繋ぎ直しを待つホストには印が付く", async () => {
  const app = await open("./fixtures/sidebar-hosts.tsx", OPTIONS);
  await app.wait(50);
  expect(app.count("id:sidebar-host-tabs")).toBe(1);
  expect(app.count("id:sidebar-host-tab-active")).toBe(1);
  expect(app.count("id:sidebar-host-connecting")).toBe(1);
  await app.press("label:my-desktop");
  await app.wait(50);
  expect(app.shows("text:displayed:host-1")).toBe(true);
});

test("タブの＋と末尾の追加ボタンから、前に繋いだ端末・新しい接続先へ繋ぐ", async () => {
  const app = await open("./fixtures/sidebar-hosts.tsx", OPTIONS);
  await app.wait(50);
  await app.press("id:sidebar-host-connect");
  await app.press("text:office");
  await app.wait(50);
  expect(app.shows("text:event:connect-saved:host-2")).toBe(true);
  await app.press("id:sidebar-add");
  await app.press("text:別の端末に接続");
  await app.wait(100);
  await app.press("text:新しい接続先…");
  await app.wait(50);
  expect(app.shows("text:event:connect-new")).toBe(true);
});

test("接続先のタブの右クリックから、繋ぎ直し・切断・削除を頼む", async () => {
  const app = await open("./fixtures/sidebar-hosts.tsx", OPTIONS);
  await app.wait(50);
  await app.rightClick("label:my-desktop");
  await app.press("text:接続し直す");
  await app.wait(50);
  expect(app.shows("text:event:retry:host-1")).toBe(true);
  await app.rightClick("label:my-desktop");
  await app.press("text:切断");
  await app.wait(50);
  expect(app.shows("text:event:disconnect:host-1")).toBe(true);
  await app.rightClick("label:my-desktop");
  await app.press("text:接続先から削除");
  await app.wait(50);
  expect(app.shows("text:event:remove:host-1:my-desktop")).toBe(true);
});
