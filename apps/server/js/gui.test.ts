import { describe, expect, test } from "bun:test";
import { GuiUnavailableError } from "../../../packages/core/ipc-handler";
import { createGuiClients } from "./gui";
import { ConnectionClosedError } from "../../../packages/protocol/src/rpc";

describe("createGuiClients", () => {
  test("最後に名乗ったGUIへ頼み、外れたら前のGUIへ戻る", async () => {
    const asked: Array<[number, string]> = [];
    const gui = createGuiClients(async (conn, method) => {
      asked.push([conn, method]);
      return conn;
    });
    await expect(gui.call("gui.fontSize", null)).rejects.toBeInstanceOf(GuiUnavailableError);
    gui.handlers["gui.register"]?.(null, { conn: 1 });
    gui.handlers["gui.register"]?.(null, { conn: 2 });
    expect(await gui.call("gui.fontSize", null)).toBe(2);
    gui.disconnected(2);
    expect(await gui.call("gui.fontSize", null)).toBe(1);
    gui.handlers["gui.unregister"]?.(null, { conn: 1 });
    await expect(gui.call("gui.fontSize", null)).rejects.toBeInstanceOf(GuiUnavailableError);
    expect(asked).toEqual([
      [2, "gui.fontSize"],
      [1, "gui.fontSize"],
    ]);
  });

  test("最後に操作したGUIが名乗っていれば、そのGUIへ頼む", async () => {
    let active: number | null = 1;
    const gui = createGuiClients(
      async (conn) => conn,
      () => active,
    );
    gui.handlers["gui.register"]?.(null, { conn: 1 });
    gui.handlers["gui.register"]?.(null, { conn: 2 });
    expect(await gui.call("gui.fontSize", null)).toBe(1);
    // 名乗っていない接続（CLIなど）が最後に操作しても、名乗ったGUIへ頼む
    active = 3;
    expect(await gui.call("gui.fontSize", null)).toBe(2);
  });

  test("答える前にGUIが閉じたら、居なかったのと同じに扱う", async () => {
    const gui = createGuiClients(async (conn) => {
      throw new ConnectionClosedError(conn);
    });
    gui.handlers["gui.register"]?.(null, { conn: 1 });
    await expect(gui.call("gui.notify", null)).rejects.toBeInstanceOf(GuiUnavailableError);
  });
});
