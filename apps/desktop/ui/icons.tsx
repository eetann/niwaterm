// lucide（https://lucide.dev、ISCライセンス）のアイコンを、Canvasへパスで描く。
// nshはSVGを表示できないため、使うアイコンのパスだけをここへ書き写す。色はテーマのトークンで指す。

import { Canvas, Path2D, signal, token } from "nsh";
import { LUCIDE_ICON_DATA } from "./lucide-icons.generated";

/** lucideの24x24の座標で書いたパス */
export type IconPaths = readonly string[];

export const X: IconPaths = ["M18 6 6 18", "m6 6 12 12"];
export const Plus: IconPaths = ["M5 12h14", "M12 5v14"];
export const ChevronDown: IconPaths = ["m6 9 6 6 6-6"];
export const ChevronRight: IconPaths = ["m9 18 6-6-6-6"];
export const Check: IconPaths = ["M20 6 9 17l-5-5"];
export const Minus: IconPaths = ["M5 12h14"];
export const ArrowUpToLine: IconPaths = ["M5 3h14", "m18 13-6-6-6 6", "M12 7v14"];
export const Bell: IconPaths = [
  "M10.268 21a2 2 0 0 0 3.464 0",
  "M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326",
];

/** 設定に書かれた名前のアイコンが無いときに出す */
export const CircleQuestionMark: IconPaths = [
  "M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20",
  "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3",
  "M12 17h.01",
];

let lucideIndex: { icons: Record<string, string[]>; aliases: Record<string, string> } | null = null;

/**
 * 設定から文字列で受け取ったlucideのアイコン名（kebab-case、https://lucide.dev/icons/ の表記）の
 * パス。無い名前ならnull
 */
export function lucideIcon(name: string): IconPaths | null {
  lucideIndex ??= JSON.parse(LUCIDE_ICON_DATA) as typeof lucideIndex & object;
  const key = name.trim().toLowerCase();
  const canonical = lucideIndex.aliases[key] ?? key;
  return lucideIndex.icons[canonical] ?? null;
}

/**
 * 配色を差し替えた回数。`token()`はsignalではないので、アイコンはこれを読んで描き直す。
 * `setTheme`を呼んだ側が増やす
 */
export const themeRevision = signal(0);

export type ColorToken =
  | "foreground"
  | "background"
  | "muted-foreground"
  | "warning"
  | "info"
  | "success"
  | "destructive"
  | "primary"
  | "primary-foreground";

export function Icon(props: {
  icon: IconPaths;
  color?: ColorToken;
  /** 設定で利用者が決めた色（CSSの色）。colorより優先する */
  rawColor?: string;
  size?: number;
}) {
  const size = props.size ?? 14;
  return (
    <Canvas
      style={{ width: size, height: size }}
      draw={(cx, area) => {
        themeRevision();
        const scale = area.width / 24;
        cx.resetTransform();
        cx.scale(scale, scale);
        cx.strokeStyle = props.rawColor ?? token(props.color ?? "foreground");
        cx.lineWidth = 2;
        cx.lineCap = "round";
        cx.lineJoin = "round";
        for (const d of props.icon) cx.stroke(new Path2D(d));
      }}
    />
  );
}
