// appearance.backgroundImageを、nshで描ける形へ振り分ける。nshのViewのbackgroundImageは
// グラデーションしか描けないので、画像はImageを最背面へ敷いて描く。

/** 背景の描き方。グラデーションはViewのbackgroundImage、画像はImageのsrc */
export type BackgroundLayer = { kind: "gradient"; css: string } | { kind: "image"; src: string };

const GRADIENT_PREFIXES = [
  "linear-gradient(",
  "radial-gradient(",
  "conic-gradient(",
  "repeating-linear-gradient(",
  "repeating-radial-gradient(",
  "repeating-conic-gradient(",
];

/** `url(...)`の中身。引用符は外す */
function urlOf(value: string): string | null {
  const match = /^url\(\s*(['"]?)(.*)\1\s*\)$/isu.exec(value);
  return match?.[2] ?? null;
}

/** ローカルのファイルパスをImageへ渡せるfileのURLにする */
export function fileUrlOf(path: string): string {
  const normalized = path.replace(/\\/gu, "/");
  return normalized.startsWith("/") ? `file://${normalized}` : `file:///${normalized}`;
}

/**
 * 設定の値（CSSのbackground-image値か画像ファイルのパス）の描き方。noneや空ならnull。
 * Electrobun版と同じく、CSSの関数形式でない値は画像ファイルのパスとみなす
 */
export function backgroundLayerOf(value: string): BackgroundLayer | null {
  const trimmed = value.trim();
  const lowered = trimmed.toLowerCase();
  if (trimmed === "" || lowered === "none") return null;
  if (GRADIENT_PREFIXES.some((prefix) => lowered.startsWith(prefix))) {
    return { kind: "gradient", css: trimmed };
  }
  if (lowered.startsWith("url(")) {
    const url = urlOf(trimmed);
    if (url === null || url === "") return null;
    return { kind: "image", src: /^[a-z][a-z0-9+.-]*:/iu.test(url) ? url : fileUrlOf(url) };
  }
  return { kind: "image", src: fileUrlOf(trimmed) };
}
