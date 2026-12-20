import { expect, test } from "bun:test";
import { serverExitingOf } from "./lifecycle";

test("server.exitingの理由を読み、知らない理由はnull", () => {
  expect(serverExitingOf({ reason: "shutdown" })).toEqual({ reason: "shutdown" });
  expect(serverExitingOf({ reason: "allClosed" })).toEqual({ reason: "allClosed" });
  expect(serverExitingOf({ reason: "crash" })).toBeNull();
  expect(serverExitingOf(null)).toBeNull();
});
