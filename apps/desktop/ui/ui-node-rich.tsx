// UI部品のうち、入力部品（Input・Select・Checkboxなど）と入れ物（Card・Tabs・Tableなど）を描く。
// 入力部品の値はダイアログ（ui-dialog.tsx）が持ち、描画の文脈（UiContext.form）から読み書きする。
// 入力部品はダイアログの外（ステータスバーなど）では値の置き場が無いので描かない。

import type { UiElement, UiFormValue, UiOption, UiTone } from "@niwaterm/config";
import { Scroll, signal, Text, View } from "nsh";
import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  AccordionTrigger,
  Checkbox,
  Input,
  Radio,
  RadioGroup,
  Select,
  Slider,
  Switch,
  Tab,
  Tabs,
} from "nsh/base";
import type { JSX } from "nsh/jsx-runtime";
import { Check, ChevronDown, ChevronRight, CircleQuestionMark, Icon, lucideIcon } from "./icons";
import { ICON_TONE_TOKEN, toTone, withUserClass } from "./ui-node-model";
import type { UiContext } from "./ui-node";
import { INPUT_SELECTION } from "./input-selection";

type RenderAll = (content: () => UiElement["children"], ctx: UiContext) => JSX.Element;

/** ダイアログの外で入力部品を描こうとしたときに、1度だけ知らせる */
let warnedOutsideForm = false;

const FIELD_BOX = `rounded-md border border-input px-2 text-sm text-foreground focus:ring-2 focus:ring-ring disabled:opacity-50 ${INPUT_SELECTION}`;
const POPUP_CLASS = "max-h-72 min-w-40 rounded-md border border-border bg-popover p-1 shadow-md";
const OPTION_CLASS =
  "cursor-pointer rounded-sm px-2 py-1 text-sm text-popover-foreground focus:bg-accent checked:text-primary disabled:opacity-50";

/** Alertの枠と地 */
const ALERT_TONE_CLASS: Record<UiTone, string> = {
  default: "border-border bg-muted/30",
  muted: "border-border bg-muted/30",
  primary: "border-primary/50 bg-primary/10",
  info: "border-info/50 bg-info/10",
  success: "border-success/50 bg-success/10",
  warning: "border-warning/50 bg-warning/10",
  destructive: "border-destructive/50 bg-destructive/10",
};

const ALERT_ICON: Record<UiTone, string> = {
  default: "info",
  muted: "info",
  primary: "info",
  info: "info",
  success: "circle-check",
  warning: "triangle-alert",
  destructive: "circle-x",
};

const ALIGN_CLASS = { start: "", center: "text-center", end: "text-right" } as const;

function optionsOf(value: unknown): UiOption[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (o): o is UiOption => typeof o === "object" && o !== null && typeof o.value === "string",
  );
}

const labelOfOption = (o: UiOption) => (typeof o.label === "string" ? o.label : o.value);

/** 入力部品の名前と、今の値の読み書き。ダイアログの外ならnull */
function bind(el: UiElement, ctx: UiContext) {
  const name = (el.props as { name?: unknown }).name;
  if (!ctx.form || typeof name !== "string" || name === "") {
    if (!ctx.form && !warnedOutsideForm) {
      warnedOutsideForm = true;
      ctx.onError(`入力部品（${el.$ui}）はniwa.ui.dialog・sheetの中でしか使えません`);
    }
    return null;
  }
  const form = ctx.form;
  return {
    value: () => form.value(name),
    set: (value: UiFormValue) => form.set(name, value),
    submit: () => form.submit(),
  };
}

function CheckMark(props: { checked: boolean; round?: boolean }) {
  return (
    <View
      class={`mt-0.5 size-4 items-center justify-center border ${props.round ? "rounded-full" : "rounded-sm"} ${props.checked ? "border-primary" : "border-input"}`}
    >
      {props.checked ? (
        props.round ? (
          <View class="size-2 rounded-full bg-primary" />
        ) : (
          <Icon icon={Check} color="primary" size={12} />
        )
      ) : null}
    </View>
  );
}

/** 入力部品と入れ物を描く。ほかの種類ならnull */
export function renderRich(el: UiElement, ctx: UiContext, renderAll: RenderAll): JSX.Element {
  switch (el.$ui) {
    case "input":
    case "textarea": {
      const b = bind(el, ctx);
      if (!b) return null;
      const p = el.props as {
        placeholder?: unknown;
        disabled?: unknown;
        secret?: unknown;
        rows?: unknown;
        class?: unknown;
      };
      const multiline = el.$ui === "textarea";
      const rows = typeof p.rows === "number" && p.rows > 0 ? p.rows : 3;
      return (
        <Input
          class={withUserClass(multiline ? `${FIELD_BOX} py-1` : `h-8 ${FIELD_BOX}`, p.class)}
          style={multiline ? { height: rows * 20 + 10 } : undefined}
          multiline={multiline}
          masked={p.secret === true}
          readonly={p.disabled === true}
          placeholder={typeof p.placeholder === "string" ? p.placeholder : undefined}
          defaultValue={String(b.value() ?? "")}
          onChange={(e) => b.set(e.value)}
          onSubmit={multiline ? undefined : () => b.submit()}
        />
      );
    }
    case "select": {
      const b = bind(el, ctx);
      if (!b) return null;
      const p = el.props;
      const options = () => optionsOf(p.options);
      const current = () => options().find((o) => o.value === b.value());
      return (
        <Select
          items={options().map((o) => ({
            value: o.value,
            title: labelOfOption(o),
            ...(o.disabled === true ? { disabled: true } : {}),
          }))}
          value={typeof b.value() === "string" && b.value() !== "" ? String(b.value()) : null}
          disabled={p.disabled === true}
          searchable={p.searchable === true}
          searchPlaceholder="絞り込む..."
          popupClass={POPUP_CLASS}
          itemClass={OPTION_CLASS}
          searchClass={`border-b border-border px-2 py-1 text-sm text-popover-foreground ${INPUT_SELECTION}`}
          onChange={(e) => b.set(e.value ?? "")}
          trigger={
            <View
              class={withUserClass(
                `h-8 cursor-pointer flex-row items-center justify-between gap-2 ${FIELD_BOX}`,
                p.class,
              )}
            >
              <Text class={current() ? "text-sm text-foreground" : "text-sm text-muted-foreground"}>
                {current() ? labelOfOption(current() as UiOption) : (p.placeholder ?? "選ぶ...")}
              </Text>
              <Icon icon={ChevronDown} color="muted-foreground" size={14} />
            </View>
          }
        />
      );
    }
    case "checkbox":
    case "switch": {
      const b = bind(el, ctx);
      if (!b) return null;
      const p = el.props;
      const checked = () => b.value() === true;
      const label =
        el.children.length > 0 ? (
          renderAll(() => el.children, ctx)
        ) : typeof p.label === "string" ? (
          <Text>{p.label}</Text>
        ) : null;
      if (el.$ui === "checkbox") {
        return (
          <Checkbox
            class={withUserClass(
              "cursor-pointer flex-row items-start gap-2 text-sm text-popover-foreground disabled:opacity-50",
              p.class,
            )}
            disabled={p.disabled === true}
            checked={checked()}
            onChange={(e) => b.set(e.checked)}
          >
            <CheckMark checked={checked()} />
            {label}
          </Checkbox>
        );
      }
      return (
        <Switch
          class={withUserClass(
            "cursor-pointer flex-row items-center gap-2 text-sm text-popover-foreground disabled:opacity-50",
            p.class,
          )}
          disabled={p.disabled === true}
          checked={checked()}
          trackClass={`h-5 w-9 justify-center rounded-full px-0.5 ${checked() ? "items-end bg-primary" : "items-start bg-input"}`}
          thumbClass="size-4 rounded-full bg-background shadow-sm"
          onChange={(e) => b.set(e.checked)}
        >
          {label}
        </Switch>
      );
    }
    case "radio-group": {
      const b = bind(el, ctx);
      if (!b) return null;
      const p = el.props;
      const horizontal = p.orientation === "horizontal";
      return (
        <RadioGroup
          class={withUserClass(horizontal ? "flex-row flex-wrap gap-3" : "gap-1.5", p.class)}
          axis={horizontal ? "horizontal" : "vertical"}
        >
          <Each of={optionsOf(p.options)}>
            {(o) => (
              <Radio
                class="cursor-pointer flex-row items-start gap-2 text-sm text-popover-foreground disabled:opacity-50"
                disabled={p.disabled === true || o().disabled === true}
                checked={b.value() === o().value}
                onChange={(e) => {
                  if (e.checked) b.set(o().value);
                }}
              >
                <CheckMark checked={b.value() === o().value} round />
                <Text>{labelOfOption(o())}</Text>
              </Radio>
            )}
          </Each>
        </RadioGroup>
      );
    }
    case "slider": {
      const b = bind(el, ctx);
      if (!b) return null;
      const p = el.props;
      const min = typeof p.min === "number" ? p.min : 0;
      const max = typeof p.max === "number" && p.max > min ? p.max : min + 100;
      const step = typeof p.step === "number" && p.step > 0 ? p.step : 1;
      const value = () => (typeof b.value() === "number" ? Number(b.value()) : min);
      return (
        <View class={withUserClass("flex-row items-center gap-3", p.class)}>
          <Slider
            class="h-5 flex-1 justify-center"
            min={min}
            max={max}
            step={step}
            value={value()}
            disabled={p.disabled === true}
            trackClass="h-1.5 rounded-full bg-muted"
            rangeClass="h-full rounded-full bg-primary"
            thumbClass="size-4 rounded-full border border-primary bg-background shadow-sm"
            onChange={(e) => b.set(Array.isArray(e.value) ? Number(e.value[0]) : Number(e.value))}
          />
          <Text class="w-10 text-right text-sm text-muted-foreground">{String(value())}</Text>
        </View>
      );
    }
    case "field": {
      const p = el.props;
      return (
        <View class={withUserClass("gap-1.5", p.class)}>
          {typeof p.label === "string" ? (
            <Text class="text-sm font-medium text-popover-foreground">{p.label}</Text>
          ) : null}
          {renderAll(() => el.children, ctx)}
          {typeof p.description === "string" && p.description !== "" ? (
            <Text class="text-xs text-muted-foreground">{p.description}</Text>
          ) : null}
          {typeof p.error === "string" && p.error !== "" ? (
            <Text class="text-xs text-destructive">{p.error}</Text>
          ) : null}
        </View>
      );
    }
    case "card": {
      const p = el.props;
      return (
        <View
          class={withUserClass("gap-2 rounded-lg border border-border bg-muted/30 p-3", p.class)}
        >
          {typeof p.title === "string" ? (
            <Text class="text-sm font-semibold text-popover-foreground">{p.title}</Text>
          ) : null}
          {typeof p.description === "string" ? (
            <Text class="text-xs text-muted-foreground">{p.description}</Text>
          ) : null}
          {renderAll(() => el.children, ctx)}
        </View>
      );
    }
    case "alert": {
      const p = el.props;
      const tone = toTone(p.tone, "info");
      const icon = typeof p.icon === "string" ? p.icon : ALERT_ICON[tone];
      return (
        <View
          class={withUserClass(
            `flex-row items-start gap-2 rounded-md border p-3 ${ALERT_TONE_CLASS[tone]}`,
            p.class,
          )}
        >
          <Icon
            icon={lucideIcon(icon) ?? CircleQuestionMark}
            color={tone === "default" || tone === "muted" ? "foreground" : ICON_TONE_TOKEN[tone]}
            size={16}
          />
          <View class="flex-1 gap-1 text-sm text-popover-foreground">
            {typeof p.title === "string" ? <Text class="font-semibold">{p.title}</Text> : null}
            {renderAll(() => el.children, ctx)}
          </View>
        </View>
      );
    }
    case "tabs": {
      const p = el.props;
      const tabs = () =>
        el.children.filter(
          (c): c is Extract<UiElement, { $ui: "tab" }> => typeof c !== "string" && c.$ui === "tab",
        );
      const first = tabs()[0]?.props.value;
      const selected = signal(
        typeof p.defaultValue === "string" && tabs().some((t) => t.props.value === p.defaultValue)
          ? p.defaultValue
          : first,
      );
      const panel = () => tabs().find((t) => t.props.value === selected());
      return (
        <View class={withUserClass("gap-2", p.class)}>
          <Tabs class="flex-row gap-1 border-b border-border" accessibilityLabel="タブ">
            <Each of={tabs()}>
              {(t) => (
                <Tab
                  class={`cursor-pointer border-b-2 px-3 py-1.5 text-sm ${selected() === t().props.value ? "border-primary text-popover-foreground" : "border-transparent text-muted-foreground"}`}
                  selected={selected() === t().props.value}
                  onPress={() => selected.set(t().props.value)}
                >
                  <Text>{String(t().props.label ?? t().props.value)}</Text>
                </Tab>
              )}
            </Each>
          </Tabs>
          <If when={panel()}>{(t) => renderAll(() => t().children, ctx)}</If>
        </View>
      );
    }
    case "tab":
      // Tabsの外に置いたTabは、ただの入れ物として中身を出す
      return <View class="gap-2">{renderAll(() => el.children, ctx)}</View>;
    case "accordion": {
      const p = el.props;
      const items = () =>
        el.children.filter(
          (c): c is Extract<UiElement, { $ui: "accordion-item" }> =>
            typeof c !== "string" && c.$ui === "accordion-item",
        );
      const open = signal<string[]>(
        Array.isArray(p.defaultValue) ? p.defaultValue.filter((v) => typeof v === "string") : [],
      );
      return (
        <Accordion
          class={withUserClass("rounded-md border border-border", p.class)}
          value={open()}
          multiple={p.multiple === true}
          onChange={(e) => open.set(e.value)}
        >
          <Each of={items()}>
            {(item) => (
              <AccordionItem value={item().props.value} class="border-b border-border">
                <AccordionHeader>
                  <AccordionTrigger class="cursor-pointer flex-row items-center gap-2 px-3 py-2 hover:bg-accent">
                    <Icon
                      icon={open().includes(item().props.value) ? ChevronDown : ChevronRight}
                      color="muted-foreground"
                      size={14}
                    />
                    <Text class="flex-1 text-sm text-popover-foreground">
                      {String(item().props.title ?? item().props.value)}
                    </Text>
                  </AccordionTrigger>
                </AccordionHeader>
                <AccordionPanel class="gap-2 px-3 pb-3 text-sm text-popover-foreground">
                  {renderAll(() => item().children, ctx)}
                </AccordionPanel>
              </AccordionItem>
            )}
          </Each>
        </Accordion>
      );
    }
    case "accordion-item":
      return <View class="gap-2">{renderAll(() => el.children, ctx)}</View>;
    case "table": {
      const p = el.props;
      const columns = () => (Array.isArray(p.columns) ? p.columns : []);
      const rows = () => (Array.isArray(p.rows) ? p.rows : []);
      return (
        <View class={withUserClass("overflow-hidden rounded-md border border-border", p.class)}>
          <View class="flex-row border-b border-border bg-muted/30">
            <Each of={columns()}>
              {(c) => (
                <Text
                  class={`flex-1 px-2 py-1.5 text-xs font-medium text-muted-foreground ${ALIGN_CLASS[c().align ?? "start"]}`}
                >
                  {String(c().label ?? c().key)}
                </Text>
              )}
            </Each>
          </View>
          <Each of={rows()}>
            {(row) => (
              <View class="flex-row border-b border-border">
                <Each of={columns()}>
                  {(c) => {
                    const cell = row()[c().key];
                    return (
                      <View
                        class={`flex-1 flex-row px-2 py-1.5 text-sm text-popover-foreground ${c().align === "end" ? "justify-end" : c().align === "center" ? "justify-center" : ""}`}
                      >
                        {typeof cell === "object" && cell !== null ? (
                          renderAll(() => [cell], ctx)
                        ) : (
                          <Text>{cell === undefined ? "" : String(cell)}</Text>
                        )}
                      </View>
                    );
                  }}
                </Each>
              </View>
            )}
          </Each>
        </View>
      );
    }
    case "scroll-area": {
      const p = el.props;
      const maxHeight = typeof p.maxHeight === "number" && p.maxHeight > 0 ? p.maxHeight : 240;
      return (
        <Scroll class={withUserClass("", p.class)} style={{ maxHeight }}>
          <View class="gap-2">{renderAll(() => el.children, ctx)}</View>
        </Scroll>
      );
    }
    case "dialog":
    case "sheet":
      // 外枠はniwa.ui.dialog・sheetだけが描く。中に置かれたら中身だけを出す
      return <View class="gap-2">{renderAll(() => el.children, ctx)}</View>;
    default:
      return null;
  }
}
