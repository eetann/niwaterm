// 設定から届いたUI部品（@niwaterm/configのUiElement）を描ける形へ揃え、tone・size・variantを
// Tailwindのクラスへ引く。設定VMから来る値は型どおりとは限らないので、知らない種類は落とし、
// 知らないtone・size・variantは既定に戻す。
// クラスは表に書き切る（組み立てると、nshのビルド時のクラス検査がtypoを拾えなくなるため）。

import type { UiContent, UiElement, UiSize, UiTone } from "@niwaterm/config";
import type { ColorToken } from "./icons";
import { isUiElement } from "../../../packages/config/src/ui";
import { htmlToUiContent } from "../../../packages/core/html-to-ui";

const TONES: readonly UiTone[] = [
  "default",
  "muted",
  "primary",
  "info",
  "success",
  "warning",
  "destructive",
];
const SIZES: readonly UiSize[] = ["xs", "sm", "md"];

export function toTone(value: unknown, fallback: UiTone = "default"): UiTone {
  return TONES.includes(value as UiTone) ? (value as UiTone) : fallback;
}

export function toSize(value: unknown, fallback: UiSize): UiSize {
  return SIZES.includes(value as UiSize) ? (value as UiSize) : fallback;
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/**
 * 届いた値を描ける中身の並びにする。数値は文字に、配列は平らにし、部品でない値は落とす。
 * 落とした部品の種類は`onUnknown`へ渡す（設定の書き間違いを利用者へ知らせるため）
 */
export function normalizeUiContent(
  value: unknown,
  onUnknown?: (kind: string) => void,
): UiContent[] {
  const out: UiContent[] = [];
  const visit = (v: unknown): void => {
    if (v === null || v === undefined || typeof v === "boolean") return;
    if (Array.isArray(v)) {
      for (const child of v) visit(child);
      return;
    }
    if (typeof v === "number") {
      if (Number.isFinite(v)) out.push(String(v));
      return;
    }
    if (typeof v === "string") {
      if (v !== "") out.push(v);
      return;
    }
    if (!isUiElement(v)) {
      const kind = (v as { $ui?: unknown }).$ui;
      onUnknown?.(typeof kind === "string" ? kind : JSON.stringify(v).slice(0, 40));
      return;
    }
    const children = normalizeUiContent(v.children, onUnknown);
    if (v.$ui === "fragment") {
      out.push(...children);
      return;
    }
    const props = typeof v.props === "object" && v.props !== null ? v.props : {};
    out.push({ ...v, props, children } as UiElement);
  };
  visit(value);
  return out;
}

/** 部品の中身の文字だけを並べる（ツールチップ・読み上げの文言に使う） */
export function uiContentText(content: readonly UiContent[]): string {
  return content.map((c) => (typeof c === "string" ? c : uiContentText(c.children))).join("");
}

/**
 * 部品に出すUI部品。contentがあればそれを、無くtextも空ならhtmlを部品へ写したものを返す。
 * nshはHTMLを描けないので、htmlはよく使うタグだけを部品にする（htmlToUiContent）
 */
export function contentOrHtml(
  content: readonly UiContent[],
  text: string,
  html: string,
): UiContent[] {
  if (content.length > 0 || text !== "" || html === "") return [...content];
  return htmlToUiContent(html);
}

/** 文字の色。toneを省いた文字には付けず、置き場所の文字色を継がせる */
export const TEXT_TONE_CLASS: Record<UiTone, string> = {
  default: "text-foreground",
  muted: "text-muted-foreground",
  primary: "text-primary",
  info: "text-info",
  success: "text-success",
  warning: "text-warning",
  destructive: "text-destructive",
};

/** アイコンの線の色（テーマのトークン名） */
export const ICON_TONE_TOKEN: Record<UiTone, ColorToken> = {
  default: "foreground",
  muted: "muted-foreground",
  primary: "primary",
  info: "info",
  success: "success",
  warning: "warning",
  destructive: "destructive",
};

export const TEXT_SIZE_CLASS: Record<UiSize, string> = {
  xs: "text-xs",
  sm: "text-sm",
  md: "text-base",
};

export const ICON_SIZE: Record<UiSize, number> = { xs: 12, sm: 14, md: 16 };

/** 塗りつぶし（solid）の背景と、その上の文字色 */
const SOLID_CLASS: Record<UiTone, string> = {
  default: "bg-primary text-primary-foreground",
  muted: "bg-muted text-muted-foreground",
  primary: "bg-primary text-primary-foreground",
  info: "bg-info text-background",
  success: "bg-success text-background",
  warning: "bg-warning text-background",
  destructive: "bg-destructive text-background",
};

/** 塗りつぶしの上に置くアイコンの色 */
const SOLID_ICON_TOKEN: Record<UiTone, ColorToken> = {
  default: "primary-foreground",
  muted: "muted-foreground",
  primary: "primary-foreground",
  info: "background",
  success: "background",
  warning: "background",
  destructive: "background",
};

const SOFT_CLASS: Record<UiTone, string> = {
  default: "bg-muted text-foreground",
  muted: "bg-muted text-muted-foreground",
  primary: "bg-primary/15 text-primary",
  info: "bg-info/15 text-info",
  success: "bg-success/15 text-success",
  warning: "bg-warning/15 text-warning",
  destructive: "bg-destructive/15 text-destructive",
};

const OUTLINE_CLASS: Record<UiTone, string> = {
  default: "border border-border text-foreground",
  muted: "border border-border text-muted-foreground",
  primary: "border border-primary text-primary",
  info: "border border-info text-info",
  success: "border border-success text-success",
  warning: "border border-warning text-warning",
  destructive: "border border-destructive text-destructive",
};

export type FillVariant = "solid" | "soft" | "outline";

/** 中に置く文字とアイコンの色。塗りの上ではtoneの色ではなく塗りに合わせた色になる */
export interface InkStyle {
  /** 背景・枠のクラス（文字色を除く） */
  box: string;
  text: string;
  icon: ColorToken;
}

function splitInk(classes: string): { box: string; text: string } {
  const parts = classes.split(" ");
  return {
    box: parts.filter((p) => !p.startsWith("text-")).join(" "),
    text: parts.filter((p) => p.startsWith("text-")).join(" "),
  };
}

export function fillStyle(variant: FillVariant, tone: UiTone): InkStyle {
  const table =
    variant === "solid" ? SOLID_CLASS : variant === "outline" ? OUTLINE_CLASS : SOFT_CLASS;
  const { box, text } = splitInk(table[tone]);
  const icon = variant === "solid" ? SOLID_ICON_TOKEN[tone] : ICON_TONE_TOKEN[tone];
  return { box, text, icon };
}

export function badgeVariant(value: unknown): FillVariant {
  return pick(value, ["solid", "soft", "outline"], "soft");
}

export const BADGE_SIZE_CLASS: Record<UiSize, string> = {
  xs: "h-4 px-1 rounded-xs",
  sm: "h-5 px-1.5 rounded-sm",
  md: "h-6 px-2 rounded-sm",
};

export type ButtonVariant = FillVariant | "ghost";

export function buttonVariant(value: unknown): ButtonVariant {
  return pick(value, ["solid", "soft", "outline", "ghost"], "ghost");
}

/** ボタンの背景・枠。乗せたとき・押したときの変化も含める */
export function buttonStyle(variant: ButtonVariant, tone: UiTone): InkStyle {
  if (variant === "ghost") {
    return {
      box: "hover:bg-accent active:bg-accent",
      text: TEXT_TONE_CLASS[tone],
      icon: ICON_TONE_TOKEN[tone],
    };
  }
  const ink = fillStyle(variant, tone);
  const feedback = variant === "outline" ? "hover:bg-accent" : "hover:opacity-90";
  return { ...ink, box: `${ink.box} ${feedback}` };
}

export const BUTTON_SIZE_CLASS: Record<UiSize, string> = {
  xs: "h-5 px-1.5 gap-1 rounded-sm",
  sm: "h-6 px-2 gap-1.5 rounded-md",
  md: "h-8 px-3 gap-2 rounded-md",
};

/** アイコンだけのボタンは正方形にする */
export const ICON_BUTTON_SIZE_CLASS: Record<UiSize, string> = {
  xs: "size-5 rounded-sm",
  sm: "size-6 rounded-md",
  md: "size-8 rounded-md",
};

export const INDICATOR_TONE_CLASS: Record<UiTone, string> = {
  default: "bg-foreground",
  muted: "bg-muted-foreground",
  primary: "bg-primary",
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  destructive: "bg-destructive",
};

const ALIGN_CLASS = {
  start: "items-start",
  center: "items-center",
  end: "items-end",
  stretch: "items-stretch",
} as const;

const JUSTIFY_CLASS = {
  start: "justify-start",
  center: "justify-center",
  end: "justify-end",
  between: "justify-between",
} as const;

/** Row・Stackの並べ方のクラス。gapはTailwindの段階の数値をそのままクラスにする */
export function stackClass(
  direction: "row" | "column",
  props: { gap?: unknown; align?: unknown; justify?: unknown; wrap?: unknown },
): string {
  const align = pick(
    props.align,
    ["start", "center", "end", "stretch"],
    direction === "row" ? "center" : "start",
  );
  const justify = pick(props.justify, ["start", "center", "end", "between"], "start");
  const classes = [
    direction === "row" ? "flex-row" : "flex-col",
    ALIGN_CLASS[align],
    JUSTIFY_CLASS[justify],
  ];
  if (typeof props.gap === "number" && Number.isFinite(props.gap) && props.gap >= 0) {
    // 0.5刻みまで（Tailwindのgap-0.5・gap-1.5）
    classes.push(`gap-${Math.round(props.gap * 2) / 2}`);
  }
  if (props.wrap === true) classes.push("flex-wrap");
  return classes.join(" ");
}

/** 利用者のclassを後ろに足す。後に書いたクラスが勝つ */
export function withUserClass(base: string, user: unknown): string {
  return typeof user === "string" && user.trim() !== "" ? `${base} ${user.trim()}` : base;
}
