import { setTheme, token } from "nsh";
import { expect, test } from "nsh/test";
import { defaultAppearance } from "../../../packages/config/src/appearance";
import { colorSchemeFor, themeFromAppearance } from "./app-theme";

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

test("backgroundOpacityが1未満なら、ウィンドウとサイドバーの地が透ける", () => {
  setTheme(themeFromAppearance(defaultAppearance));
  expect(token("window")).toBe("#1e1e2eff");
  setTheme(themeFromAppearance({ ...defaultAppearance, backgroundOpacity: 0.5 }));
  // 地の色はそのまま、不透明度だけが下がる
  expect(token("window").slice(0, 7)).toBe("#1e1e2e");
  expect(token("window").slice(7)).not.toBe("ff");
  expect(token("chrome").slice(7)).not.toBe("ff");
  expect(token("background")).toBe("#1e1e2eff");
  setTheme(null);
});

test("地の明るさから、ウィンドウの外観の明暗を決める", () => {
  expect(colorSchemeFor("#1e1e2e")).toBe("dark");
  expect(colorSchemeFor("#fbf1c7")).toBe("light");
  expect(colorSchemeFor("#fdf6e3")).toBe("light");
  expect(colorSchemeFor("#fff")).toBe("light");
  expect(colorSchemeFor("#000000ff")).toBe("dark");
});

test("地の色が読めないときはOSの外観に任せる", () => {
  expect(colorSchemeFor("rgb(255, 255, 255)")).toBe("system");
  expect(colorSchemeFor("#12345")).toBe("system");
});
