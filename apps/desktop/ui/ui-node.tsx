// 設定から届いたUI部品（@niwaterm/configのUiElement）をnshの部品で描く。
// 文字色・文字の大きさは親のViewから継がれる（nshの文字スタイルはCSSと同じく継承する）ので、
// 置き場所は自分のViewに`text-xs text-muted-foreground`などを付け、部品はtoneを指定したときだけ色を上書きする。
// アイコンはCanvasに描くため継承が効かず、色と大きさを描画の文脈（UiContext）で子へ渡す。

import type { UiContent, UiElement, UiFormValue, UiMenuEntry, UiSize } from "@niwaterm/config";
import { Text, View } from "nsh";
import { Button, Menu, MenuItem, MenuSeparator, Progress, Tooltip } from "nsh/base";
import type { JSX } from "nsh/jsx-runtime";
import { CircleQuestionMark, type ColorToken, Icon, lucideIcon } from "./icons";
import { spinClass } from "./spin";
import { renderRich } from "./ui-node-rich";
import {
  BADGE_SIZE_CLASS,
  BUTTON_SIZE_CLASS,
  badgeVariant,
  buttonStyle,
  buttonVariant,
  fillStyle,
  ICON_BUTTON_SIZE_CLASS,
  ICON_SIZE,
  ICON_TONE_TOKEN,
  INDICATOR_TONE_CLASS,
  normalizeUiContent,
  stackClass,
  TEXT_SIZE_CLASS,
  TEXT_TONE_CLASS,
  toSize,
  toTone,
  uiContentText,
  withUserClass,
} from "./ui-node-model";

const TOOLTIP_CLASS =
  "flex-row items-center gap-2 rounded-md border border-border bg-popover px-2 py-1 shadow-md text-xs text-popover-foreground";
const MENU_CLASS = "min-w-40 max-w-80 rounded-md border border-border bg-popover p-1 shadow-md";
const MENU_ROW_CLASS =
  "cursor-pointer flex-row items-center gap-2 rounded-sm px-2 py-1 text-xs text-popover-foreground hover:bg-accent focus:bg-accent disabled:opacity-50 data-destructive:text-destructive";

type MenuPlacement = "top" | "bottom" | "left" | "right";

function toPlacement(value: unknown, fallback: MenuPlacement): MenuPlacement {
  return value === "top" || value === "bottom" || value === "left" || value === "right"
    ? value
    : fallback;
}

/** ダイアログの入力部品の値の読み書き */
export interface UiFormContext {
  /** 今の値（signalを読むので、描画の中で呼ぶと変わったときに描き直す） */
  value(name: string): UiFormValue | undefined;
  set(name: string, value: UiFormValue): void;
  /** 1行の入力欄でEnterが押された */
  submit(): void;
}

/** 子へ渡す描画の文脈 */
export interface UiContext {
  /** 置き場所の大きさ。sizeを省いた部品はこれに従う */
  size: UiSize;
  /** toneを省いたアイコンの色。文字色と揃える */
  icon: ColorToken;
  /** ボタン・メニューの操作が終わった後（ターミナルへフォーカスを返すなど） */
  onAction?: () => void;
  /** placementを省いたMenuを開く向き */
  menuPlacement: MenuPlacement;
  /** 設定の関数が失敗したとき */
  onError: (message: string) => void;
  /** ダイアログの中なら、入力部品の値の置き場 */
  form?: UiFormContext;
}

function call(fn: unknown, ctx: UiContext, what: string): void {
  if (typeof fn !== "function") return;
  const report = (err: unknown) => ctx.onError(`${what}が失敗しました: ${String(err)}`);
  try {
    const result: unknown = fn();
    if (result instanceof Promise) result.catch(report);
  } catch (err) {
    report(err);
  }
}

function iconSize(value: unknown, ctx: UiContext): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  return ICON_SIZE[toSize(value, ctx.size)];
}

function UiIcon(props: { name: unknown; color: ColorToken; size: number; tooltip?: JSX.Element }) {
  const paths = typeof props.name === "string" ? lucideIcon(props.name) : null;
  return (
    <View tooltip={props.tooltip}>
      <Icon icon={paths ?? CircleQuestionMark} color={props.color} size={props.size} />
    </View>
  );
}

function tooltipOf(value: unknown, ctx: UiContext): JSX.Element | undefined {
  if (typeof value === "string") {
    return value === "" ? undefined : (
      <Tooltip class={TOOLTIP_CLASS} placement="top">
        <Text>{value}</Text>
      </Tooltip>
    );
  }
  const content = normalizeUiContent(value);
  if (content.length === 0) return undefined;
  return (
    <Tooltip class={TOOLTIP_CLASS} placement="top">
      {renderAll(() => content, { ...ctx, size: "xs", icon: "foreground" })}
    </Tooltip>
  );
}

/**
 * 行を保つ鍵。種類とname（無ければ位置）が同じ行は、中身を差し替えても作り直さない。
 * ダイアログの中身をupdateで差し替えたときに、入力欄が作り直されて打っている途中の文字・フォーカスを失わないため
 */
function rowKey(c: UiContent, index: number): string {
  if (typeof c === "string") return `#text:${index}`;
  const name = (c.props as { name?: unknown }).name;
  return typeof name === "string" && name !== "" ? `${c.$ui}:${name}` : `${c.$ui}#${index}`;
}

/**
 * 行の今の部品を読む部品。propsとchildrenを読むたびに行の中身を引くので、JSXの中で読めば差し替えに追従する
 * （行は種類ごとに分けて保つので、$uiは変わらない）
 */
function live(el: () => UiElement): UiElement {
  const props = new Proxy({} as Record<string, unknown>, {
    get: (_target, key) => (el().props as Record<string | symbol, unknown>)[key],
    has: (_target, key) => key in el().props,
    ownKeys: () => Reflect.ownKeys(el().props),
    getOwnPropertyDescriptor: (_target, key) => {
      const value = (el().props as Record<string | symbol, unknown>)[key];
      return value === undefined ? undefined : { configurable: true, enumerable: true, value };
    },
  });
  return {
    get $ui() {
      return el().$ui;
    },
    props,
    get children() {
      return el().children;
    },
  } as UiElement;
}

function renderAll(content: () => readonly UiContent[], ctx: UiContext): JSX.Element {
  return (
    <Each of={content()} key={rowKey}>
      {(c) => {
        const first = c();
        return typeof first === "string" ? (
          <Text>{c() as string}</Text>
        ) : (
          renderElement(live(c as () => UiElement), ctx)
        );
      }}
    </Each>
  );
}

/** Textの中身。文字とTextは同じ段落の一部（span）、ほかの部品は文中に並ぶ */
function renderInline(content: () => readonly UiContent[], ctx: UiContext): JSX.Element {
  return (
    <Each of={content()} key={rowKey}>
      {(item) => {
        const first = item();
        return typeof first === "string" ? (
          <Text>{item() as string}</Text>
        ) : (
          renderSpan(live(item as () => UiElement), ctx)
        );
      }}
    </Each>
  );
}

function renderSpan(c: UiElement, ctx: UiContext): JSX.Element {
  if (c.$ui === "text") {
    const p = c.props;
    const span = textClass(p, null);
    const icon = p.tone === undefined ? ctx.icon : ICON_TONE_TOKEN[toTone(p.tone)];
    return <Text class={span}>{renderInline(() => c.children, { ...ctx, icon })}</Text>;
  }
  return renderElement(c, ctx);
}

function textClass(
  p: {
    tone?: unknown;
    size?: unknown;
    bold?: unknown;
    italic?: unknown;
    mono?: unknown;
    truncate?: unknown;
    class?: unknown;
  },
  ctx: UiContext | null,
): string {
  const classes: string[] = [];
  if (p.tone !== undefined) classes.push(TEXT_TONE_CLASS[toTone(p.tone)]);
  // 段落の中の文字（ctxがnull）は、sizeを指定したときだけ大きさを変える
  if (p.size !== undefined || ctx) classes.push(TEXT_SIZE_CLASS[toSize(p.size, ctx?.size ?? "xs")]);
  if (p.bold === true) classes.push("font-semibold");
  if (p.italic === true) classes.push("italic");
  if (p.mono === true) classes.push("font-mono");
  if (p.truncate === true) classes.push("truncate");
  return withUserClass(classes.join(" "), p.class);
}

function renderMenuEntry(entry: UiMenuEntry, ctx: UiContext): JSX.Element {
  if (entry === "separator") return <MenuSeparator class="my-1 h-px bg-border" />;
  if (typeof entry !== "object" || entry === null) return null;
  const tone = toTone(entry.tone);
  return (
    <MenuItem
      class={MENU_ROW_CLASS}
      disabled={entry.disabled === true}
      destructive={tone === "destructive"}
      onSelect={() => {
        call(entry.onSelect, ctx, `メニュー「${entry.label}」`);
        ctx.onAction?.();
      }}
    >
      {typeof entry.icon === "string" ? (
        <UiIcon
          name={entry.icon}
          color={tone === "default" ? "foreground" : ICON_TONE_TOKEN[tone]}
          size={ICON_SIZE.xs}
        />
      ) : null}
      <Text class={withUserClass("flex-1", tone === "default" ? "" : TEXT_TONE_CLASS[tone])}>
        {String(entry.label ?? "")}
      </Text>
      {typeof entry.shortcut === "string" ? (
        <Text class="text-muted-foreground">{entry.shortcut}</Text>
      ) : null}
    </MenuItem>
  );
}

function renderElement(el: UiElement, ctx: UiContext): JSX.Element {
  const tooltip = tooltipOf(el.props.tooltip, ctx);
  switch (el.$ui) {
    case "fragment":
      return renderAll(() => el.children, ctx);
    case "text": {
      const p = el.props;
      const icon = p.tone === undefined ? ctx.icon : ICON_TONE_TOKEN[toTone(p.tone)];
      return (
        <Text class={textClass(p, ctx)} tooltip={tooltip}>
          {renderInline(() => el.children, { ...ctx, icon })}
        </Text>
      );
    }
    case "icon": {
      const p = el.props;
      const color = p.tone === undefined ? ctx.icon : ICON_TONE_TOKEN[toTone(p.tone)];
      return <UiIcon name={p.name} color={color} size={iconSize(p.size, ctx)} tooltip={tooltip} />;
    }
    case "badge": {
      const p = el.props;
      const size = toSize(p.size, ctx.size);
      const ink = fillStyle(badgeVariant(p.variant), toTone(p.tone));
      const box = `flex-row items-center gap-1 ${BADGE_SIZE_CLASS[size]} ${ink.box} ${ink.text} ${TEXT_SIZE_CLASS.xs}`;
      return (
        <View class={withUserClass(box, p.class)} tooltip={tooltip}>
          {renderAll(() => el.children, { ...ctx, size: "xs", icon: ink.icon })}
        </View>
      );
    }
    case "kbd": {
      const p = el.props;
      const size = toSize(p.size, ctx.size);
      const box = `rounded-xs border border-border bg-muted px-1 font-mono text-muted-foreground ${TEXT_SIZE_CLASS[size]}`;
      return (
        <View class={withUserClass(box, p.class)} tooltip={tooltip}>
          <Text>{uiContentText(el.children)}</Text>
        </View>
      );
    }
    case "separator": {
      const p = el.props;
      const line =
        p.orientation === "horizontal"
          ? "h-px self-stretch bg-border"
          : "w-px self-stretch bg-border";
      return <View class={withUserClass(line, p.class)} />;
    }
    case "spinner": {
      const p = el.props;
      const color = p.tone === undefined ? ctx.icon : ICON_TONE_TOKEN[toTone(p.tone)];
      return (
        <View class={withUserClass(spinClass(), p.class)} tooltip={tooltip}>
          <UiIcon name="loader-circle" color={color} size={iconSize(p.size, ctx)} />
        </View>
      );
    }
    case "progress": {
      const p = el.props;
      const determinate = typeof p.value === "number" && Number.isFinite(p.value);
      const fill = INDICATOR_TONE_CLASS[toTone(p.tone, "primary")];
      return (
        <View tooltip={tooltip}>
          <Progress
            class={withUserClass("flex-row items-center gap-2", p.class)}
            value={determinate ? p.value : undefined}
            indeterminate={!determinate}
            trackClass="h-1.5 w-24 overflow-hidden rounded-full bg-muted"
            indicatorClass={
              determinate
                ? `h-full rounded-full ${fill}`
                : `h-full w-1/3 animate-pulse rounded-full ${fill}`
            }
          >
            {renderAll(() => el.children, ctx)}
          </Progress>
        </View>
      );
    }
    case "indicator": {
      const p = el.props;
      const dot = `size-2 rounded-full ${INDICATOR_TONE_CLASS[toTone(p.tone)]}${p.pulse === true ? " animate-pulse" : ""}`;
      return <View class={withUserClass(dot, p.class)} tooltip={tooltip} />;
    }
    case "row":
    case "stack": {
      const p = el.props;
      const box = stackClass(el.$ui === "row" ? "row" : "column", p);
      return (
        <View class={withUserClass(box, p.class)} tooltip={tooltip}>
          {renderAll(() => el.children, ctx)}
        </View>
      );
    }
    case "button": {
      const p = el.props;
      const size = toSize(p.size, ctx.size);
      const ink = buttonStyle(buttonVariant(p.variant), toTone(p.tone));
      const iconOnly = el.children.length === 0;
      const box = [
        "cursor-pointer flex-row items-center justify-center disabled:opacity-50",
        iconOnly ? ICON_BUTTON_SIZE_CLASS[size] : BUTTON_SIZE_CLASS[size],
        ink.box,
        ink.text,
        TEXT_SIZE_CLASS[size],
      ].join(" ");
      const label = uiContentText(el.children) || (typeof p.icon === "string" ? p.icon : "");
      return (
        <Button
          class={withUserClass(box, p.class)}
          disabled={p.disabled === true}
          accessibilityLabel={label}
          tooltip={tooltip}
          onPress={() => {
            call(p.onClick, ctx, `ボタン「${label}」`);
            ctx.onAction?.();
          }}
        >
          {typeof p.icon === "string" ? (
            <UiIcon name={p.icon} color={ink.icon} size={ICON_SIZE[size]} />
          ) : null}
          {renderAll(() => el.children, { ...ctx, size, icon: ink.icon })}
        </Button>
      );
    }
    case "menu": {
      const p = el.props;
      const items = Array.isArray(p.items) ? p.items : [];
      return (
        <Menu
          popupClass={MENU_CLASS}
          placement={toPlacement(p.placement, ctx.menuPlacement)}
          onClose={() => ctx.onAction?.()}
          trigger={
            <View
              class={withUserClass("cursor-pointer flex-row items-center", p.class)}
              tooltip={tooltip}
            >
              {renderAll(() => el.children, ctx)}
            </View>
          }
        >
          <Each of={items}>{(entry) => renderMenuEntry(entry(), ctx)}</Each>
        </Menu>
      );
    }
    default:
      return renderRich(el, ctx, renderAll);
  }
}

export interface UiContentViewProps {
  /** 設定から届いた値（UiElement・文字列・それらの配列）。変わるたびに描き直す */
  content: () => unknown;
  /** sizeを省いた部品の大きさ。置き場所の文字の大きさと揃える */
  size?: UiSize;
  /** toneを省いたアイコンの色。置き場所の文字色と揃える */
  iconColor?: ColorToken;
  /** placementを省いたMenuを開く向き。既定は下。画面の下端に置くなら上にする */
  menuPlacement?: MenuPlacement;
  /** ボタン・メニューの操作が終わった後 */
  onAction?: () => void;
  /** ダイアログの中なら、入力部品の値の置き場 */
  form?: UiFormContext;
}

/**
 * UI部品を並べて描く。包むViewは持たないので、並べ方と文字の色・大きさは置き場所のViewで決める。
 * 知らない部品の種類と、部品のコールバックの失敗はコンソールへ出す
 */
export function UiContentView(props: UiContentViewProps) {
  const ctx: UiContext = {
    size: props.size ?? "xs",
    icon: props.iconColor ?? "foreground",
    onAction: props.onAction,
    menuPlacement: props.menuPlacement ?? "bottom",
    onError: (message) => console.error(`[ui] ${message}`),
    form: props.form,
  };
  const content = () =>
    normalizeUiContent(props.content(), (kind) => {
      console.error(`[ui] 知らない部品は描けません: ${kind}`);
    });
  return renderAll(content, ctx);
}
