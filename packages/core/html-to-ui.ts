// 設定のhtml（ステータスバー・サイドバーのツールバー・ホバーボタン）を、UI部品（UiContent）へ置き換える。
// nsh版はHTMLを描けないため、文字の飾りに使うよく使うタグだけを部品へ写し、ほかのタグは外して中身の文字を残す。
// 属性（class・style等）は読まない。設定のcssはnsh版では効かないので、classを写しても意味が無い。

import { Kbd, Text, type UiContent, type UiTextProps } from "@niwaterm/config";

/** 部品へ写すタグ。ドキュメント（ステータスバーのページ）の一覧と揃える */
const TEXT_TAGS: Record<string, UiTextProps> = {
  b: { bold: true },
  strong: { bold: true },
  i: { italic: true },
  em: { italic: true },
  code: { mono: true },
  small: { size: "xs" },
};

/** 中身ごと捨てるタグ。文字として出すと中のCSS・スクリプトがそのまま並ぶ */
const DROPPED_TAGS = new Set(["style", "script"]);

/** 閉じタグを持たないタグ */
const VOID_TAGS = new Set(["br", "img", "hr", "wbr", "input"]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/giu, (whole, name: string) => {
    if (name.startsWith("#")) {
      const code =
        name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return NAMED_ENTITIES[name.toLowerCase()] ?? whole;
  });
}

interface Frame {
  tag: string;
  children: UiContent[];
}

function push(children: UiContent[], item: UiContent): void {
  const last = children.at(-1);
  if (typeof item === "string" && typeof last === "string") {
    children[children.length - 1] = last + item;
  } else if (item !== "") {
    children.push(item);
  }
}

/** 閉じたタグを部品にする。写さないタグは中身を親へそのまま並べる */
function close(frame: Frame, parent: UiContent[]): void {
  if (DROPPED_TAGS.has(frame.tag)) return;
  if (frame.tag === "kbd") {
    push(parent, Kbd(...frame.children));
    return;
  }
  const props = TEXT_TAGS[frame.tag];
  if (props && frame.children.length > 0) {
    push(parent, Text({ ...props }, ...frame.children));
    return;
  }
  for (const child of frame.children) push(parent, child);
}

const TOKEN = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-z][\w-]*)\b[^>]*>|<|[^<]+/giu;

/** htmlをUI部品にする。空白の並びはHTMLと同じく1つに詰める */
export function htmlToUiContent(html: string): UiContent[] {
  const root: Frame = { tag: "", children: [] };
  const stack: Frame[] = [root];
  const top = () => stack.at(-1) ?? root;
  for (const match of html.matchAll(TOKEN)) {
    const [token, slash, rawTag] = match;
    if (token.startsWith("<!--")) continue;
    if (rawTag === undefined) {
      if (stack.some((f) => DROPPED_TAGS.has(f.tag))) continue;
      push(top().children, decodeEntities(token.replace(/\s+/gu, " ")));
      continue;
    }
    const tag = rawTag.toLowerCase();
    if (slash === "") {
      if (tag === "br") push(top().children, "\n");
      else if (!VOID_TAGS.has(tag) && !token.endsWith("/>")) stack.push({ tag, children: [] });
      continue;
    }
    // 対応する開きタグまで閉じる。開いていないタグの閉じタグは無視する
    const at = stack.findLastIndex((f, i) => i > 0 && f.tag === tag);
    if (at < 0) continue;
    while (stack.length > at) {
      const frame = stack.pop();
      if (frame) close(frame, top().children);
    }
  }
  while (stack.length > 1) {
    const frame = stack.pop();
    if (frame) close(frame, top().children);
  }
  const out = root.children;
  const first = out[0];
  if (typeof first === "string") out[0] = first.trimStart();
  const last = out.at(-1);
  if (typeof last === "string") out[out.length - 1] = last.trimEnd();
  return out.filter((c) => c !== "");
}
