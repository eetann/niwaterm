// 設定ファイルから出すUI部品。部品はデータの木（UiElement）で、niwaterm本体がそれを描く。
// 設定VMとアプリの間はJSONと関数の目印でしかやりとりできないため、部品は描画のための関数を持たず、
// 種類（$ui）・props・childrenだけを持つ。onClickのようなコールバックは関数のまま入れてよい。
// 部品の名前と見た目の指定（tone・variant・size）はshadcn/ui・daisyUIに揃える。

/** 色の役割。テーマの配色から作られるので、テーマを変えると追従する */
export type UiTone =
  | "default"
  | "muted"
  | "primary"
  | "info"
  | "success"
  | "warning"
  | "destructive";

/** 文字・アイコン・ボタンの大きさ。省略すると置き場所の既定（ステータスバーならxs）に従う */
export type UiSize = "xs" | "sm" | "md";

/** 全部品に共通するprops */
export interface UiBaseProps {
  /**
   * Tailwindのクラス。toneやsizeで足りないときに足す。`bg-warning`のようにテーマのトークンも使える。
   * 知らないクラスは警告なしで無視される
   */
  class?: string;
  /** マウスを乗せたときに出す説明 */
  tooltip?: string | UiElement;
}

export interface UiTextProps extends UiBaseProps {
  tone?: UiTone;
  size?: UiSize;
  bold?: boolean;
  italic?: boolean;
  mono?: boolean;
  /** 1行に収め、はみ出す分を…で省く */
  truncate?: boolean;
}

export interface UiIconProps extends UiBaseProps {
  /** lucide（https://lucide.dev/icons/）のアイコン名。kebab-caseで書く */
  name: string;
  tone?: UiTone;
  /** UiSizeか、辺の長さ（pt） */
  size?: UiSize | number;
}

export interface UiBadgeProps extends UiBaseProps {
  tone?: UiTone;
  /** solid: 塗りつぶし / soft: 薄い塗り / outline: 枠線だけ。既定はsoft */
  variant?: "solid" | "soft" | "outline";
  size?: UiSize;
}

export interface UiKbdProps extends UiBaseProps {
  size?: UiSize;
}

export interface UiSeparatorProps extends UiBaseProps {
  /** 既定はvertical（Rowの中で区切る縦線） */
  orientation?: "vertical" | "horizontal";
}

export interface UiSpinnerProps extends UiBaseProps {
  tone?: UiTone;
  size?: UiSize | number;
}

export interface UiProgressProps extends UiBaseProps {
  /** 0〜100。省略すると、終わりの分からない処理として動き続ける */
  value?: number;
  tone?: UiTone;
}

export interface UiIndicatorProps extends UiBaseProps {
  tone?: UiTone;
  /** 点滅させて注意を引く */
  pulse?: boolean;
}

export interface UiStackProps extends UiBaseProps {
  /** 子どうしの間隔。Tailwindのgapの段階（1 = 4pt） */
  gap?: number;
  /** 並びと直交する向きの揃え方。既定はRowがcenter、Stackがstart */
  align?: "start" | "center" | "end" | "stretch";
  /** 並ぶ向きの寄せ方 */
  justify?: "start" | "center" | "end" | "between";
  /** 収まらないときに折り返す */
  wrap?: boolean;
}

export interface UiButtonProps extends UiBaseProps {
  /** solid: 塗りつぶし / soft: 薄い塗り / outline: 枠線 / ghost: 乗せたときだけ背景。既定はghost */
  variant?: "solid" | "soft" | "outline" | "ghost";
  tone?: UiTone;
  size?: UiSize;
  /** 文字の前に出すlucideのアイコン名。childrenを省くとアイコンだけのボタンになる */
  icon?: string;
  disabled?: boolean;
  onClick?: () => unknown;
}

/** Menuの項目。`"separator"`は区切り線 */
export type UiMenuEntry =
  | {
      label: string;
      /** lucideのアイコン名 */
      icon?: string;
      tone?: UiTone;
      /** 右端に出すキーの表記（表示だけで、キーを割り当てはしない） */
      shortcut?: string;
      disabled?: boolean;
      onSelect?: () => unknown;
    }
  | "separator";

export interface UiMenuProps extends UiBaseProps {
  items: UiMenuEntry[];
  /** メニューを開く向き。省略すると置き場所の既定（ステータスバーなら上、ほかは下）に従う */
  placement?: "top" | "bottom" | "left" | "right";
}

// ここから下の入力部品は、niwa.ui.dialog・sheetの中でだけ使える。nameを付けた部品の値が、
// 閉じたときのvaluesと、onChangeに渡るvaluesに入る

/** 入力部品の値。Input・Textarea・Select・Combobox・RadioGroupは文字、Checkbox・Switchは真偽値、Sliderは数値 */
export type UiFormValue = string | boolean | number;

/** ダイアログの入力部品の値。部品のname→値 */
export type UiFormValues = Record<string, UiFormValue>;

/** 入力部品に共通するprops */
export interface UiFieldInputProps extends UiBaseProps {
  /** valuesでの名前。ダイアログの中で重ならないようにする */
  name: string;
  disabled?: boolean;
}

export interface UiInputProps extends UiFieldInputProps {
  placeholder?: string;
  defaultValue?: string;
  /** 打った文字を伏せる */
  secret?: boolean;
}

export interface UiTextareaProps extends UiFieldInputProps {
  placeholder?: string;
  defaultValue?: string;
  /** 見えている行の数。既定は3 */
  rows?: number;
}

/** Select・Combobox・RadioGroupの選択肢 */
export interface UiOption {
  value: string;
  /** 省略するとvalueを出す */
  label?: string;
  disabled?: boolean;
}

export interface UiSelectProps extends UiFieldInputProps {
  options: UiOption[];
  defaultValue?: string;
  placeholder?: string;
  /** 一覧の上に絞り込みの欄を出す（Comboboxはこれが既定でtrue） */
  searchable?: boolean;
}

export interface UiCheckboxProps extends UiFieldInputProps {
  /** 横に出す文字。childrenでも書ける */
  label?: string;
  defaultChecked?: boolean;
}

export interface UiRadioGroupProps extends UiFieldInputProps {
  options: UiOption[];
  defaultValue?: string;
  /** 既定はvertical */
  orientation?: "vertical" | "horizontal";
}

export interface UiSliderProps extends UiFieldInputProps {
  /** 既定は0 */
  min?: number;
  /** 既定は100 */
  max?: number;
  /** 既定は1 */
  step?: number;
  /** 既定はmin */
  defaultValue?: number;
}

/** 入力部品にラベル・説明・エラーを添える */
export interface UiFieldProps extends UiBaseProps {
  label?: string;
  description?: string;
  /** 赤字で出す。onChangeで中身を差し替えて出し入れする */
  error?: string;
}

/** 囲みの枠 */
export interface UiCardProps extends UiBaseProps {
  title?: string;
  description?: string;
}

/** 目立たせる知らせの枠 */
export interface UiAlertProps extends UiBaseProps {
  /** 既定はinfo */
  tone?: UiTone;
  title?: string;
  /** lucideのアイコン名。省略するとtoneの既定のアイコン */
  icon?: string;
}

/** タブで切り替える。子はTab */
export interface UiTabsProps extends UiBaseProps {
  /** 開いたときに選んでおくTabのvalue。省略すると先頭 */
  defaultValue?: string;
}

/** Tabsの1枚。子はその中身 */
export interface UiTabProps extends UiBaseProps {
  value: string;
  label: string;
}

/** 畳める見出しの並び。子はAccordionItem */
export interface UiAccordionProps extends UiBaseProps {
  /** 同時に複数を開ける */
  multiple?: boolean;
  /** 開いておくAccordionItemのvalue */
  defaultValue?: string[];
}

export interface UiAccordionItemProps extends UiBaseProps {
  value: string;
  title: string;
}

export interface UiTableColumn {
  /** rowsの各行でこの列の値を引く名前 */
  key: string;
  label: string;
  /** 既定はstart */
  align?: "start" | "center" | "end";
}

export interface UiTableProps extends UiBaseProps {
  columns: UiTableColumn[];
  /** 1行ごとに、列のkey→中身 */
  rows: Record<string, string | number | UiElement>[];
}

/** 中身が高すぎるときに縦にスクロールさせる */
export interface UiScrollAreaProps extends UiBaseProps {
  /** この高さ(pt)を超えたらスクロールする。既定は240 */
  maxHeight?: number;
}

/** ダイアログ・シートの下端に並べるボタン。押すとダイアログを閉じ、idがresultのactionになる */
export interface UiDialogAction {
  id: string;
  /** 省略時はidが"cancel"なら「キャンセル」、ほかはid */
  label?: string;
  /** 既定は先頭がprimary、"cancel"がdefault */
  tone?: UiTone;
  /** 既定は先頭がsolid、ほかはoutline */
  variant?: "solid" | "soft" | "outline" | "ghost";
}

export interface UiDialogProps extends UiBaseProps {
  title?: string;
  description?: string;
  /**
   * 下端のボタン。左から並べる順に書く。1行の入力欄でEnterを押すと、"cancel"でない先頭のボタンを押したことになる。
   * 省略すると閉じるボタンだけを出す（押すとresultはnull）
   */
  actions?: UiDialogAction[];
  /** 幅。既定はmd */
  size?: "sm" | "md" | "lg";
}

export interface UiSheetProps extends UiDialogProps {
  /** 出す辺。既定はright */
  side?: "left" | "right" | "top" | "bottom";
}

/** 部品の種類ごとのprops。childrenはUiElement側に分けて持つ */
interface UiPropsMap {
  fragment: Record<string, never>;
  text: UiTextProps;
  icon: UiIconProps;
  badge: UiBadgeProps;
  kbd: UiKbdProps;
  separator: UiSeparatorProps;
  spinner: UiSpinnerProps;
  progress: UiProgressProps;
  indicator: UiIndicatorProps;
  row: UiStackProps;
  stack: UiStackProps;
  button: UiButtonProps;
  menu: UiMenuProps;
  input: UiInputProps;
  textarea: UiTextareaProps;
  select: UiSelectProps;
  checkbox: UiCheckboxProps;
  switch: UiCheckboxProps;
  "radio-group": UiRadioGroupProps;
  slider: UiSliderProps;
  field: UiFieldProps;
  card: UiCardProps;
  alert: UiAlertProps;
  tabs: UiTabsProps;
  tab: UiTabProps;
  accordion: UiAccordionProps;
  "accordion-item": UiAccordionItemProps;
  table: UiTableProps;
  "scroll-area": UiScrollAreaProps;
  dialog: UiDialogProps;
  sheet: UiSheetProps;
}

export type UiKind = keyof UiPropsMap;

/** 部品1つ。`$ui`で種類を見分ける */
export type UiElement = {
  [K in UiKind]: { $ui: K; props: UiPropsMap[K]; children: UiContent[] };
}[UiKind];

/** 描かれる中身。文字列・数値はそのまま文字になる */
export type UiContent = UiElement | string;

/** 子として書けるもの。null・undefined・真偽値は何も出さず、配列は平らに展開する */
export type UiChild = UiElement | string | number | boolean | null | undefined | UiChild[];

type WithChildren<P> = P & { children?: UiChild };

export const UI_KINDS: readonly UiKind[] = [
  "fragment",
  "text",
  "icon",
  "badge",
  "kbd",
  "separator",
  "spinner",
  "progress",
  "indicator",
  "row",
  "stack",
  "button",
  "menu",
  "input",
  "textarea",
  "select",
  "checkbox",
  "switch",
  "radio-group",
  "slider",
  "field",
  "card",
  "alert",
  "tabs",
  "tab",
  "accordion",
  "accordion-item",
  "table",
  "scroll-area",
  "dialog",
  "sheet",
];

export function isUiElement(value: unknown): value is UiElement {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { $ui?: unknown }).$ui === "string" &&
    (UI_KINDS as readonly string[]).includes((value as { $ui: string }).$ui)
  );
}

/** 子を描ける形へ揃える。fragmentは中身へ開き、何も出さない値は落とす */
export function flattenUiChildren(children: UiChild, out: UiContent[] = []): UiContent[] {
  if (children === null || children === undefined || typeof children === "boolean") return out;
  if (Array.isArray(children)) {
    for (const child of children) flattenUiChildren(child, out);
    return out;
  }
  if (typeof children === "number") {
    out.push(String(children));
    return out;
  }
  if (typeof children === "string") {
    if (children !== "") out.push(children);
    return out;
  }
  if (children.$ui === "fragment") {
    out.push(...children.children);
    return out;
  }
  out.push(children);
  return out;
}

function isPropsObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" && value !== null && !Array.isArray(value) && !isUiElement(value)
  );
}

function build<K extends UiKind>(
  kind: K,
  props: WithChildren<UiPropsMap[K]> | undefined,
  rest: UiChild[],
): UiElement {
  const { children, ...own } = (props ?? {}) as WithChildren<UiPropsMap[K]>;
  return {
    $ui: kind,
    props: own as UiPropsMap[K],
    children: flattenUiChildren([children, rest]),
  } as UiElement;
}

/** propsを省いて子だけを並べても書ける部品 */
export interface UiComponent<P> {
  (props: WithChildren<P>, ...children: UiChild[]): UiElement;
  (...children: UiChild[]): UiElement;
}

/** propsが必須の部品 */
export type UiRequiredComponent<P> = (props: WithChildren<P>, ...children: UiChild[]) => UiElement;

function component<K extends UiKind>(kind: K): UiComponent<UiPropsMap[K]> {
  return ((first?: unknown, ...rest: UiChild[]) =>
    isPropsObject(first)
      ? build(kind, first as WithChildren<UiPropsMap[K]>, rest)
      : build(kind, undefined, [first as UiChild, ...rest])) as UiComponent<UiPropsMap[K]>;
}

function requiredComponent<K extends UiKind>(kind: K): UiRequiredComponent<UiPropsMap[K]> {
  return (props, ...rest) => build(kind, props, rest);
}

/** 文字。中にTextを入れると同じ段落の一部（太字の一語など）、Icon・Badgeを入れると文中に並ぶ */
export const Text = component("text");
/** lucideのアイコン。`Icon("git-branch")`とも書ける */
export const Icon = ((props: UiIconProps | string) =>
  build("icon", typeof props === "string" ? { name: props } : props, [])) as (
  props: UiIconProps | string,
) => UiElement;
/** 件数や状態を示す小さなラベル */
export const Badge = component("badge");
/** キーの表記（`Ctrl+B`など） */
export const Kbd = component("kbd");
/** 区切り線 */
export const Separator = component("separator");
/** 処理中を示す回転するアイコン */
export const Spinner = component("spinner");
/** 進み具合のバー。子は右に並ぶラベル */
export const Progress = component("progress");
/** 状態を示す小さな点 */
export const Indicator = component("indicator");
/** 子を横に並べる */
export const Row = component("row");
/** 子を縦に並べる */
export const Stack = component("stack");
/** ボタン */
export const Button = component("button");
/** 子（押すと開く部分）を押すと、itemsの項目を並べたメニューを開く */
export const Menu = requiredComponent("menu");
/** 1行の入力欄（niwa.ui.dialog・sheetの中だけ） */
export const Input = requiredComponent("input");
/** 複数行の入力欄（niwa.ui.dialog・sheetの中だけ） */
export const Textarea = requiredComponent("textarea");
/** 選択肢から1つ選ぶ（niwa.ui.dialog・sheetの中だけ） */
export const Select = requiredComponent("select");
/** 絞り込める選択肢（niwa.ui.dialog・sheetの中だけ）。searchableを既定でtrueにしたSelect */
export const Combobox: UiRequiredComponent<UiSelectProps> = (props, ...children) =>
  build("select", { searchable: true, ...props }, children);
/** チェックボックス（niwa.ui.dialog・sheetの中だけ）。子はラベル */
export const Checkbox = requiredComponent("checkbox");
/** オン・オフの切り替え（niwa.ui.dialog・sheetの中だけ）。子はラベル */
export const Switch = requiredComponent("switch");
/** 選択肢から1つ選ぶラジオボタン（niwa.ui.dialog・sheetの中だけ） */
export const RadioGroup = requiredComponent("radio-group");
/** 数値を選ぶつまみ（niwa.ui.dialog・sheetの中だけ） */
export const Slider = requiredComponent("slider");
/** 入力部品にラベル・説明・エラーを添える。子は入力部品 */
export const Field = component("field");
/** 囲みの枠 */
export const Card = component("card");
/** 目立たせる知らせの枠 */
export const Alert = component("alert");
/** タブで切り替える。子はTab */
export const Tabs = component("tabs");
/** Tabsの1枚 */
export const Tab = requiredComponent("tab");
/** 畳める見出しの並び。子はAccordionItem */
export const Accordion = component("accordion");
/** Accordionの1つ */
export const AccordionItem = requiredComponent("accordion-item");
/** 表 */
export const Table = requiredComponent("table");
/** 中身が高すぎるときに縦にスクロールさせる */
export const ScrollArea = component("scroll-area");
/** niwa.ui.dialogで出すダイアログの外枠 */
export const Dialog = component("dialog");
/** niwa.ui.sheetで出す、画面の端から出る板の外枠 */
export const Sheet = component("sheet");
/** 何も包まずに子を並べる。JSXの`<>…</>` */
export const Fragment = (props?: { children?: UiChild }): UiElement => ({
  $ui: "fragment",
  props: {},
  children: flattenUiChildren(props?.children),
});

/** 部品をまとめたもの。`ui.Text("main")`のように書ける */
export const ui = {
  Text,
  Icon,
  Badge,
  Kbd,
  Separator,
  Spinner,
  Progress,
  Indicator,
  Row,
  Stack,
  Button,
  Menu,
  Input,
  Textarea,
  Select,
  Combobox,
  Checkbox,
  Switch,
  RadioGroup,
  Slider,
  Field,
  Card,
  Alert,
  Tabs,
  Tab,
  Accordion,
  AccordionItem,
  Table,
  ScrollArea,
  Dialog,
  Sheet,
  Fragment,
};
