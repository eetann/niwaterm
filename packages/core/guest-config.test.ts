import {
  buildGuestConfigPayload,
  guestConfigPayloadOf,
  isSafeRelativePath,
  relativeTo,
} from "./guest-config";
import { describe, expect, test } from "./testing";

describe("relativeTo", () => {
  test("設定ディレクトリの中なら/区切りの相対パス、外ならnull", () => {
    expect(relativeTo("/home/me/.config/niwaterm", "/home/me/.config/niwaterm/keys/a.ts")).toBe(
      "keys/a.ts",
    );
    expect(relativeTo("/home/me/.config/niwaterm/", "/home/me/other.ts")).toBeNull();
    expect(relativeTo("/home/me/.config/niwaterm", "/home/me/.config/niwaterm-x/a.ts")).toBeNull();
  });

  test("./や../を畳んでから比べる", () => {
    expect(relativeTo("C:/c/niwaterm-wip", "C:/c/niwaterm-wip/./keys.ts")).toBe("keys.ts");
    expect(relativeTo("/c/n", "/c/n/sub/../a.ts")).toBe("a.ts");
    expect(relativeTo("/c/n", "/c/n/../x.ts")).toBeNull();
  });

  test("Windowsのパスは区切りと大文字小文字を揃えて比べる", () => {
    expect(
      relativeTo("C:\\Users\\me\\.config\\niwaterm", "c:\\users\\me\\.config\\niwaterm\\a.ts"),
    ).toBe("a.ts");
  });
});

describe("isSafeRelativePath", () => {
  test("外を指すもの・絶対パスは断る", () => {
    expect(isSafeRelativePath("a/b.ts")).toBe(true);
    for (const bad of ["", "../a.ts", "a/../../b", "/etc/x", "C:/x", "a\\b", "a//b", "./a"]) {
      expect(isSafeRelativePath(bad)).toBe(false);
    }
  });
});

describe("buildGuestConfigPayload", () => {
  const files: Record<string, string> = {
    "/c/niwaterm.config.ts": "export default {}",
    "/c/keys.ts": "export const k = 1",
    "/elsewhere/x.ts": "x",
  };
  const read = (path: string) => files[path] ?? null;

  test("設定ファイルとimportしたファイルを送り、外のファイルは送らずに並べる", () => {
    const result = buildGuestConfigPayload(
      "/c",
      "/c/niwaterm.config.ts",
      ["/c/niwaterm.config.ts", "/c/keys.ts", "/elsewhere/x.ts"],
      read,
    );
    expect(result).toEqual({
      ok: true,
      payload: {
        entry: "niwaterm.config.ts",
        files: { "niwaterm.config.ts": "export default {}", "keys.ts": "export const k = 1" },
      },
      skipped: ["/elsewhere/x.ts"],
    });
  });

  test("接続先も持っているファイルは送らず、送らなかったものにも並べない", () => {
    const result = buildGuestConfigPayload(
      "/c",
      "/c/niwaterm.config.ts",
      ["/elsewhere/x.ts"],
      read,
      ["/elsewhere/sub/.."],
    );
    expect(result.ok && result.skipped).toEqual([]);
  });

  test("設定ファイルを読めなければ失敗する", () => {
    expect(buildGuestConfigPayload("/c", "/c/missing.ts", [], read).ok).toBe(false);
  });
});

describe("guestConfigPayloadOf", () => {
  test("ディレクトリの外を指すものや、設定ファイルの無い送り物は断る", () => {
    expect(guestConfigPayloadOf({ entry: "a.ts", files: { "a.ts": "x" } })).toEqual({
      entry: "a.ts",
      files: { "a.ts": "x" },
    });
    expect(guestConfigPayloadOf({ entry: "a.ts", files: { "../a.ts": "x" } })).toBeNull();
    expect(guestConfigPayloadOf({ entry: "b.ts", files: { "a.ts": "x" } })).toBeNull();
    expect(guestConfigPayloadOf({ entry: "a.ts", files: { "a.ts": 1 } })).toBeNull();
  });
});
