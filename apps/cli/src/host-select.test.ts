import { describe, expect, test } from "bun:test";
import { applyHostSelection, takeHostOption } from "./host-select";

describe("takeHostOption", () => {
  test("先頭の--hostだけを取り出す", () => {
    expect(takeHostOption(["--host", "my-pc", "tab", "new"])).toEqual({
      args: ["tab", "new"],
      host: "my-pc",
    });
    expect(takeHostOption(["--host=my-pc", "list"])).toEqual({ args: ["list"], host: "my-pc" });
    expect(takeHostOption(["list", "--host", "x"])).toEqual({
      args: ["list", "--host", "x"],
      host: null,
    });
  });
});

describe("applyHostSelection", () => {
  test("接続先を指したら環境変数へ移し、自分のタブのidを外す", () => {
    const env: NodeJS.ProcessEnv = { NIWATERM_TAB_ID: "tab-3" };
    expect(applyHostSelection(["--host", "my-pc", "list"], env)).toEqual(["list"]);
    expect(env["NIWATERM_HOST"]).toBe("my-pc");
    expect(env["NIWATERM_TAB_ID"]).toBeUndefined();
  });

  test("指していなければ自分のタブのidを残す", () => {
    const env: NodeJS.ProcessEnv = { NIWATERM_TAB_ID: "tab-3" };
    applyHostSelection(["list"], env);
    expect(env["NIWATERM_TAB_ID"]).toBe("tab-3");
  });

  test("NIWATERM_SERVER_ADDRESSで指したときも自分のタブのidを外す", () => {
    const env: NodeJS.ProcessEnv = {
      NIWATERM_TAB_ID: "tab-3",
      NIWATERM_SERVER_ADDRESS: "my-pc:1",
    };
    applyHostSelection(["list"], env);
    expect(env["NIWATERM_TAB_ID"]).toBeUndefined();
  });
});
