// 設定の`appearance`から、nshのテーマ（shadcn/uiのトークン）を作る。UIの配色はターミナルの
// 地と文字色・`appearance.ui`から派生させ、サイドバーやメニューもターミナルと揃える。
// 派生の式はElectrobun版のsrc/mainview/index.cssの`:root`と同じ。

import type { Theme } from "nsh";
import type { ResolvedAppearanceConfig } from "../../../packages/config/src/appearance";

function mix(color: string, percent: number, base: string): string {
  return `color-mix(in srgb, ${color} ${percent}%, ${base})`;
}

function translucent(color: string, opacity: number): string {
  if (opacity >= 1) return color;
  return mix(color, Math.max(0, opacity) * 100, "transparent");
}

export function themeFromAppearance(a: ResolvedAppearanceConfig): Theme {
  const fg = a.foreground;
  const bg = a.background;
  const ui = a.ui;
  // サイドバーなど、ターミナルの地より一段沈ませたい面
  const chrome = mix("#000000", 20, bg);
  const surface = mix(fg, 14, bg);
  const vars: Record<string, string> = {
    background: bg,
    foreground: fg,
    card: chrome,
    "card-foreground": fg,
    popover: chrome,
    "popover-foreground": fg,
    primary: ui.accent,
    "primary-foreground": ui.badgeForeground,
    secondary: surface,
    "secondary-foreground": fg,
    muted: surface,
    "muted-foreground": mix(fg, 62, bg),
    accent: surface,
    "accent-foreground": fg,
    destructive: ui.danger,
    border: ui.border,
    // 入力欄の枠は他の境界線より一段はっきりさせる（素のshadcnも border < input の関係を持つ）
    input: mix(ui.border, 85, fg),
    ring: ui.accent,
    sidebar: chrome,
    "sidebar-foreground": fg,
    "sidebar-primary": ui.accent,
    "sidebar-primary-foreground": ui.badgeForeground,
    "sidebar-accent": surface,
    "sidebar-accent-foreground": fg,
    "sidebar-border": ui.border,
    "sidebar-ring": ui.accent,
    // 状態を知らせる役割色。infoはエージェントの作業中のような「進行中」で、accentと同じ色
    warning: ui.warning,
    success: ui.success,
    info: ui.accent,
    // ウィンドウの地と、サイドバー・ステータスバーの地。backgroundOpacityが1未満なら
    // 透明にしたウィンドウの後ろが透ける
    window: translucent(bg, a.backgroundOpacity),
    // 背景画像はウィンドウの地の上に1枚で敷くので、サイドバーなどは塗らずに画像を見せる
    chrome: a.backgroundImage === "none" ? translucent(chrome, a.backgroundOpacity) : "transparent",
    // フォーカスしていないタイルを暗くする幕（appearance.inactiveTileDimの不透明度で重ねる）
    overlay: "#000000",
  };
  // 明暗どちらの見た目でも同じ配色にする（地の明暗はユーザーのテーマが決める）
  return { cssVars: { theme: vars } };
}
