import { describe, expect, test } from "bun:test";
import { dirExistsSync } from "./dir-stat";

describe("dirExistsSync", () => {
  test("存在するディレクトリはtrue", () => {
    expect(dirExistsSync(import.meta.dir)).toBe(true);
  });

  test("存在しないパスはfalse", () => {
    expect(dirExistsSync(`${import.meta.dir}/no-such-dir`)).toBe(false);
  });

  test("ファイルはディレクトリではないのでfalse", () => {
    expect(dirExistsSync(import.meta.path)).toBe(false);
  });
});
