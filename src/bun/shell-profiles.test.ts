import { describe, expect, test } from "bun:test";
import { detectShellProfiles } from "./shell-profiles";

describe("detectShellProfiles", () => {
  test("非Windows環境では空配列を返す", async () => {
    if (process.platform === "win32") return;
    expect(await detectShellProfiles()).toEqual([]);
  });
});
