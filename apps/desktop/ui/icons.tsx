// lucide（https://lucide.dev、ISCライセンス）のアイコンを、Canvasへパスで描く。
// nshはSVGを表示できないため、使うアイコンのパスだけをここへ書き写す。色はテーマのトークンで指す。

import { Canvas, Path2D, signal, token } from "nsh";

/** lucideの24x24の座標で書いたパス */
type IconPaths = readonly string[];

export const X: IconPaths = ["M18 6 6 18", "m6 6 12 12"];
export const Plus: IconPaths = ["M5 12h14", "M12 5v14"];
export const ChevronDown: IconPaths = ["m6 9 6 6 6-6"];
export const Minus: IconPaths = ["M5 12h14"];
export const ArrowUpToLine: IconPaths = ["M5 3h14", "m18 13-6-6-6 6", "M12 7v14"];
export const Bell: IconPaths = [
  "M10.268 21a2 2 0 0 0 3.464 0",
  "M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326",
];

/**
 * 配色を差し替えた回数。`token()`はsignalではないので、アイコンはこれを読んで描き直す。
 * `setTheme`を呼んだ側が増やす
 */
export const themeRevision = signal(0);

type ColorToken = "foreground" | "muted-foreground" | "warning" | "primary";

export function Icon(props: { icon: IconPaths; color?: ColorToken; size?: number }) {
  const size = props.size ?? 14;
  return (
    <Canvas
      style={{ width: size, height: size }}
      draw={(cx, area) => {
        themeRevision();
        const scale = area.width / 24;
        cx.resetTransform();
        cx.scale(scale, scale);
        cx.strokeStyle = token(props.color ?? "foreground");
        cx.lineWidth = 2;
        cx.lineCap = "round";
        cx.lineJoin = "round";
        for (const d of props.icon) cx.stroke(new Path2D(d));
      }}
    />
  );
}
