import { describe, expect, test } from "bun:test";
import { isDomReadyProbeLoaded } from "./browser-dom-ready-probe";

describe("isDomReadyProbeLoaded", () => {
  test("readyStateがcompleteなら読み込み済み", () => {
    expect(
      isDomReadyProbeLoaded(
        { readyState: "complete", href: "https://example.org/" },
        "https://example.org/",
      ),
    ).toBe(true);
  });

  test("読み込み途中（interactive・loading）は読み込み済みではない", () => {
    for (const readyState of ["interactive", "loading"]) {
      expect(
        isDomReadyProbeLoaded({ readyState, href: "https://example.org/" }, "https://example.org/"),
      ).toBe(false);
    }
  });

  test("ナビゲーション前のabout:blankは、初期URLがabout:blankでなければ読み込み済みではない", () => {
    const result = { readyState: "complete", href: "about:blank" };
    expect(isDomReadyProbeLoaded(result, "https://example.org/")).toBe(false);
    expect(isDomReadyProbeLoaded(result, "about:blank")).toBe(true);
  });

  test("リダイレクト等で初期URLと違うURLになっていても読み込み済みと見なす", () => {
    expect(
      isDomReadyProbeLoaded(
        { readyState: "complete", href: "https://example.org/" },
        "https://httpbin.org/redirect-to?url=https%3A%2F%2Fexample.org%2F",
      ),
    ).toBe(true);
  });

  test("形の合わない結果は読み込み済みではない", () => {
    expect(isDomReadyProbeLoaded(null, "about:blank")).toBe(false);
    expect(isDomReadyProbeLoaded("complete", "about:blank")).toBe(false);
    expect(isDomReadyProbeLoaded({ readyState: "complete" }, "about:blank")).toBe(false);
  });
});
