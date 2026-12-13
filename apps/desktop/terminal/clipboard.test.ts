import { expect, test } from "nsh/test";
import { copiedLabelOf } from "./clipboard";

test("1行なら文字数、複数行なら行数を出し、末尾の改行は数えない", () => {
  expect(copiedLabelOf("hello")).toBe("COPIED · 5文字");
  expect(copiedLabelOf("日本語\n")).toBe("COPIED · 3文字");
  expect(copiedLabelOf("a\nb\nc\n\n")).toBe("COPIED · 3行");
});

test("空なら出さない", () => {
  expect(copiedLabelOf("")).toBeNull();
  expect(copiedLabelOf("\n\n")).toBeNull();
});
