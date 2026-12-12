import { expect, test } from "nsh/test";
import { lucideIcon } from "./icons";

test("lucideのアイコンを名前で引ける", () => {
  expect(lucideIcon("search")?.length).toBe(2);
  // circleはパスへ直してある
  expect(lucideIcon("search")?.[1]?.startsWith("M3 11a8 8")).toBe(true);
});

test("別名・大文字・前後の空白でも引け、無い名前はnull", () => {
  expect(lucideIcon("alarm-check")).toEqual(lucideIcon("alarm-clock-check"));
  expect(lucideIcon(" Search ")).toEqual(lucideIcon("search"));
  expect(lucideIcon("no-such-icon")).toBeNull();
});
