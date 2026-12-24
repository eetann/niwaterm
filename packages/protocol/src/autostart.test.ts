import { describe, expect, test } from "bun:test";
import { autostartSetParamsOf, autostartStatusOf } from "./autostart";

describe("autostart", () => {
  test("登録する・外すの引数を読む", () => {
    expect(autostartSetParamsOf({ enabled: true })).toEqual({ enabled: true });
    expect(autostartSetParamsOf({ enabled: "yes" })).toBeNull();
    expect(autostartSetParamsOf(null)).toBeNull();
  });

  test("答えの形を確かめる", () => {
    expect(autostartStatusOf({ enabled: true, command: "x" })).toEqual({
      enabled: true,
      command: "x",
    });
    expect(autostartStatusOf({ enabled: false, command: null })).toEqual({
      enabled: false,
      command: null,
    });
    expect(autostartStatusOf({ enabled: 1 })).toBeNull();
  });
});
