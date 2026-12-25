// 設定の`appearance`から、nshのテーマ（shadcn/uiのトークン）を作る。UIの配色はターミナルの
// 地と文字色・`appearance.ui`から派生させ、サイドバーやメニューもターミナルと揃える。

import type { Theme } from "nsh";
import type { ResolvedAppearanceConfig } from "../../../packages/config/src/appearance";

function mix(color: string, percent: number, base: string): string {
  return `color-mix(in srgb, ${color} ${percent}%, ${base})`;
}

function translucent(color: string, opacity: number): string {
  if (opacity >= 1) return color;
  return mix(color, Math.max(0, opacity) * 100, "transparent");
}

/** `#rgb`・`#rrggbb`・`#rrggbbaa`（不透明度は捨てる）を0〜1のRGBで読む。それ以外の書き方はnull */
function parseHex(color: string): [number, number, number] | null {
  const hex = color.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]+$/.test(hex)) return null;
  const channel = (i: number, len: number) =>
    parseInt(hex.slice(i, i + len).repeat(3 - len), 16) / 255;
  if (hex.length === 3) return [channel(0, 1), channel(1, 1), channel(2, 1)];
  if (hex.length === 6 || hex.length === 8) return [channel(0, 2), channel(2, 2), channel(4, 2)];
  return null;
}

/**
 * ウィンドウの外観（OSの明暗）をテーマの地の明暗に合わせるための値。入力欄の選択色や
 * 非アクティブなウィンドウの選択色はOSの外観で決まるので、OSの明暗のままだと地と食い違って
 * 選択中の文字が埋もれる。地の色が読めないときはOSに任せる
 */
export function colorSchemeFor(background: string): "light" | "dark" | "system" {
  const rgb = parseHex(background);
  if (!rgb) return "system";
  const [r, g, b] = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [
    number,
    number,
    number,
  ];
  // WCAGの相対輝度。黒・白それぞれとのコントラスト比が等しくなる0.179を境にする
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.179 ? "light" : "dark";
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
