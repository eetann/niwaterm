import { describe, expect, test } from "bun:test";
import { basename, dirname, isAbsolute, resolve } from "./path";

describe("サーバーのpath", () => {
  test("Windowsのパスも絶対パスとして扱う", () => {
    expect(isAbsolute("C:\\Users\\me")).toBe(true);
    expect(isAbsolute("C:/Users/me")).toBe(true);
    expect(isAbsolute("/home/me")).toBe(true);
    expect(isAbsolute("src")).toBe(false);
    expect(isAbsolute("C:src")).toBe(false);
  });

  test("基準のパスの区切りで組み立て、.と..を畳む", () => {
    expect(resolve("C:\\Users\\me", "src\\app")).toBe("C:\\Users\\me\\src\\app");
    expect(resolve("C:\\Users\\me", "../you/./x")).toBe("C:\\Users\\you\\x");
    expect(resolve("/home/me", "src/../lib")).toBe("/home/me/lib");
    expect(resolve("/home/me", "D:\\work")).toBe("D:\\work");
    expect(resolve("C:\\", "..")).toBe("C:\\");
  });

  test("basename・dirname", () => {
    expect(basename("C:\\work\\repo\\")).toBe("repo");
    expect(basename("/home/me/repo")).toBe("repo");
    expect(dirname("C:\\work\\repo")).toBe("C:\\work");
    expect(dirname("C:\\work")).toBe("C:\\");
    expect(dirname("/home/me")).toBe("/home");
    expect(dirname("/home")).toBe("/");
  });
});
