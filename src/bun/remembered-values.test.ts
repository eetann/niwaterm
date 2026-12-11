import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFileRememberedValuesStore } from "./remembered-values";

describe("createFileRememberedValuesStore", () => {
  test("保存した値を別のstoreからも読める", () => {
    const path = join(mkdtempSync(join(tmpdir(), "niwaterm-tmpl-")), "nested", "values.json");
    createFileRememberedValuesStore(path).set("t", { a: "1" });
    expect(createFileRememberedValuesStore(path).get("t")).toEqual({ a: "1" });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ t: { a: "1" } });
  });

  test("壊れたファイル・文字列でない値は無視する", () => {
    const dir = mkdtempSync(join(tmpdir(), "niwaterm-tmpl-"));
    const broken = join(dir, "broken.json");
    writeFileSync(broken, "{");
    expect(createFileRememberedValuesStore(broken).get("t")).toBeUndefined();

    const mixed = join(dir, "mixed.json");
    writeFileSync(mixed, JSON.stringify({ t: { a: "1", b: 2 }, u: "x" }));
    const store = createFileRememberedValuesStore(mixed);
    expect(store.get("t")).toEqual({ a: "1" });
    expect(store.get("u")).toBeUndefined();
  });
});
