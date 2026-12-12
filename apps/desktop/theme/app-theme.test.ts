import { setTheme, token } from "nsh";
import { expect, test } from "nsh/test";
import { defaultAppearance } from "../../../packages/config/src/appearance";
import { themeFromAppearance } from "./app-theme";

test("既定のappearanceから作ったテーマをnshが読める", () => {
  setTheme(themeFromAppearance(defaultAppearance));
  expect(token("background")).toBe("#1e1e2eff");
  expect(token("primary")).toBe("#89b4faff");
  setTheme(null);
});

test("uiの色が役割色のトークンになる", () => {
  const appearance = {
    ...defaultAppearance,
    ui: { ...defaultAppearance.ui, warning: "#ff0000", success: "#00ff00" },
  };
  setTheme(themeFromAppearance(appearance));
  expect(token("warning")).toBe("#ff0000ff");
  expect(token("success")).toBe("#00ff00ff");
  setTheme(null);
});
