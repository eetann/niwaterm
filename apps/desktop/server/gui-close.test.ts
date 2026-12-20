import { expect, test } from "nsh/test";
import { decideGuiClose } from "./gui-close";

test("設定で決めていれば聞かない", async () => {
  let asked = false;
  const ask = async () => {
    asked = true;
    return null;
  };
  expect(await decideGuiClose("stop", ask)).toBe("stop");
  expect(await decideGuiClose("keep", ask)).toBe("keep");
  expect(asked).toBe(false);
});

test("askなら押したボタンで決め、閉じた・キャンセルなら閉じない", async () => {
  expect(await decideGuiClose("ask", async () => ({ action: "keep", values: {} }))).toBe("keep");
  expect(await decideGuiClose("ask", async () => ({ action: "stop", values: {} }))).toBe("stop");
  expect(await decideGuiClose("ask", async () => ({ action: "cancel", values: {} }))).toBeNull();
  expect(await decideGuiClose("ask", async () => null)).toBeNull();
});
