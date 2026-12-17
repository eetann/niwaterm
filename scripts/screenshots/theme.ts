// スクリーンショットの配色。背景は不透明にする（透かすと撮影時に後ろのウィンドウが写り込む）。
// heroだけは後ろに写真を敷いてから透かして撮る（scenes/hero.ts）。

/** 夕方の海。左上に沈みかけの夕日の光、右下に薄暮の雲の紫を滲ませ、地は夕凪の深い藍 */
export const appearance = {
  background: "#0d2635",
  backgroundOpacity: 1,
  foreground: "#d6e2e7",
  backgroundImage: [
    "radial-gradient(circle at 4% 2%,",
    "rgba(255, 158, 102, 0.55) 0px,",
    "rgba(255, 140, 96, 0.32) 200px,",
    "rgba(226, 118, 128, 0.14) 420px,",
    "rgba(13, 38, 53, 0) 680px),",
    "radial-gradient(circle at 100% 100%,",
    "rgba(104, 92, 148, 0.30) 0px,",
    "rgba(104, 92, 148, 0.12) 300px,",
    "rgba(13, 38, 53, 0) 620px)",
  ].join(" "),
  ansiColors: [
    "#2c4356",
    "#e8836f",
    "#7fc7a6",
    "#f0c070",
    "#6fa8dc",
    "#b98cc4",
    "#6fc6c9",
    "#c3d3da",
    "#3e5a70",
    "#f59a84",
    "#97d9ba",
    "#ffd489",
    "#8cbeeb",
    "#cfa2d8",
    "#8adadd",
    "#e2ecf0",
  ],
  titleBar: "hidden",
  ui: {
    border: "#4f6f86",
    accent: "#b4dcf7",
    scrollbar: "#3e5a70",
  },
};

/** サイドバーのフェーズのバッジ。配色はappearanceの海に揃える */
export const phases = [
  { id: "plan", label: "プラン作成", color: "#6fa8dc" },
  { id: "implement", label: "実装", color: "#7fc7a6" },
  { id: "review", label: "レビュー", color: "#b98cc4" },
];
