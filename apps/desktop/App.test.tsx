import { expect, open, test } from "nsh/test";

test("起動中のアプリ名を出す", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("niwaterm-wip");
});
