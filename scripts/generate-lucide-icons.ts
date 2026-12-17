// nsh版（apps/desktop/）で設定から名前で指すlucideのアイコンを描くため、lucide-reactの全アイコンを
// 「アイコン名 → SVGパスの並び」にしてapps/desktop/ui/lucide-icons.generated.tsへ書き出す。
// nshはSVGを表示できず、アイコンはCanvasへPath2Dで描く。circle・rectなどもパスへ直しておき、
// 描く側がパスだけを扱えばよいようにする。
//
// lucide-reactを上げたら `bun scripts/generate-lucide-icons.ts` で作り直す。

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

type Attrs = Record<string, string>;
type IconNode = [string, Attrs][];

const root = join(import.meta.dir, "..");
const pkgDir = dirname(Bun.resolveSync("lucide-react/package.json", root));
const iconsDir = join(pkgDir, "dist/esm/icons");
const outFile = join(root, "apps/desktop/ui/lucide-icons.generated.ts");

function num(attrs: Attrs, key: string): number {
  return Number(attrs[key] ?? 0);
}

function pointsPath(points: string, close: boolean): string {
  const nums = points
    .trim()
    .split(/[\s,]+/u)
    .map(Number);
  const parts: string[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    parts.push(`${i === 0 ? "M" : "L"}${nums[i]} ${nums[i + 1]}`);
  }
  return parts.join("") + (close ? "Z" : "");
}

function ellipsePath(cx: number, cy: number, rx: number, ry: number): string {
  return `M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0`;
}

function rectPath(attrs: Attrs): string {
  const x = num(attrs, "x");
  const y = num(attrs, "y");
  const w = num(attrs, "width");
  const h = num(attrs, "height");
  // SVGと同じく、片方だけ書かれた角の丸みはもう片方にも使い、辺の半分を超えないよう詰める
  let rx = attrs["rx"] !== undefined ? num(attrs, "rx") : num(attrs, "ry");
  let ry = attrs["ry"] !== undefined ? num(attrs, "ry") : rx;
  rx = Math.min(rx, w / 2);
  ry = Math.min(ry, h / 2);
  if (rx <= 0 || ry <= 0) return `M${x} ${y}h${w}v${h}h${-w}Z`;
  const arc = (dx: number, dy: number) => `a${rx} ${ry} 0 0 1 ${dx} ${dy}`;
  return (
    `M${x + rx} ${y}h${w - 2 * rx}${arc(rx, ry)}v${h - 2 * ry}${arc(-rx, ry)}` +
    `h${-(w - 2 * rx)}${arc(-rx, -ry)}v${-(h - 2 * ry)}${arc(rx, -ry)}Z`
  );
}

function toPath([tag, attrs]: [string, Attrs]): string {
  switch (tag) {
    case "path":
      return attrs["d"] ?? "";
    case "circle":
      return ellipsePath(num(attrs, "cx"), num(attrs, "cy"), num(attrs, "r"), num(attrs, "r"));
    case "ellipse":
      return ellipsePath(num(attrs, "cx"), num(attrs, "cy"), num(attrs, "rx"), num(attrs, "ry"));
    case "line":
      return `M${num(attrs, "x1")} ${num(attrs, "y1")}L${num(attrs, "x2")} ${num(attrs, "y2")}`;
    case "polyline":
      return pointsPath(attrs["points"] ?? "", false);
    case "polygon":
      return pointsPath(attrs["points"] ?? "", true);
    case "rect":
      return rectPath(attrs);
    default:
      throw new Error(`知らないSVGの要素です: ${tag}`);
  }
}

const icons: Record<string, string[]> = {};
const aliases: Record<string, string> = {};
for (const file of readdirSync(iconsDir).sort()) {
  if (!file.endsWith(".mjs") || file === "index.mjs") continue;
  const name = file.slice(0, -".mjs".length);
  const source = readFileSync(join(iconsDir, file), "utf8");
  // 別名のファイルは本体を再exportするだけ
  const alias = /export \{ default \} from '\.\/(.+)\.mjs'/u.exec(source);
  if (alias?.[1]) {
    aliases[name] = alias[1];
    continue;
  }
  const mod = (await import(join(iconsDir, file))) as { __iconData?: { node: IconNode } };
  if (!mod.__iconData) throw new Error(`アイコンの定義が見つかりません: ${file}`);
  icons[name] = mod.__iconData.node.map(toPath);
}

const version = (
  JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as { version: string }
).version;
const data = JSON.stringify({ icons, aliases });
writeFileSync(
  outFile,
  `// scripts/generate-lucide-icons.tsが生成する。手で直さない。
// lucide（https://lucide.dev）のアイコン。ISCライセンス（Copyright (c) Lucide Contributors）

/** 元にしたlucide-reactの版 */
export const LUCIDE_VERSION = ${JSON.stringify(version)};

/**
 * \`{ icons: { 名前: SVGパスの並び }, aliases: { 別名: 名前 } }\`のJSON。
 * 起動時に大きなオブジェクトを組み立てないよう文字列で持ち、初めて引くときに読む
 */
export const LUCIDE_ICON_DATA = ${JSON.stringify(data)};
`,
);
console.log(
  `${Object.keys(icons).length}個のアイコンと${Object.keys(aliases).length}個の別名を書き出しました: ${outFile}`,
);
