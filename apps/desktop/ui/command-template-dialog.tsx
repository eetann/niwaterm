// コマンドテンプレート（commandTemplates）の入力ダイアログ。上にでき上がるコマンドのプレビュー、
// 下に`{{name}}`ごとの欄を並べ、Ctrl+Enter（macOSはCmd）で貼る・Ctrl+Shift+Enterで貼って実行・
// Ctrl+Shift+Cでコピーする。素のEnterでは送らない（選択肢を選ぶ途中で誤送信しやすいため）。
// 選択肢のある欄は、候補が多くても探せるよう絞り込み付きのComboboxにする。

import { cleanup, keymap, linkedSignal, signal, Text, View } from "nsh";
import { Combobox, Dialog, Input } from "nsh/base";
import {
  type CommandTemplateAction,
  type CommandTemplateSegment,
  emptyFieldNames,
  parseCommandTemplate,
  type PreparedCommandTemplate,
  type PreparedCommandTemplateField,
  quoteShellArg,
} from "../../../packages/core/command-template";
import { Icon, lucideIcon, CircleQuestionMark } from "./icons";
import { INPUT_SELECTION } from "./input-selection";

export interface CommandTemplateDialogProps {
  /** 選択肢を取り寄せている間はnull（読み込み中として出す） */
  template: () => PreparedCommandTemplate | null;
  /** ショートカットの表記に使う修飾キー。macOSは"Cmd"、それ以外は"Ctrl" */
  modKeyLabel: string;
  onSubmit: (values: Record<string, string>, action: CommandTemplateAction) => void;
  onCancel: () => void;
}

function initialValues(template: PreparedCommandTemplate | null): Record<string, string> {
  return Object.fromEntries((template?.fields ?? []).map((field) => [field.name, field.initial]));
}

/** 開いた時点でフォーカスする欄。focusの欄が無ければ先頭の欄 */
function initialFocusName(template: PreparedCommandTemplate): string | null {
  return (template.fields.find((field) => field.focus) ?? template.fields[0])?.name ?? null;
}

const BUTTON_CLASS =
  "cursor-pointer h-7 flex-row items-center gap-1 rounded-md border border-border px-2";

function FieldRow(props: {
  field: PreparedCommandTemplateField;
  value: () => string;
  invalid: () => boolean;
  autoFocus: boolean;
  onChange: (value: string) => void;
  onFocus: () => void;
}) {
  const { field } = props;
  const inputClass = () =>
    props.invalid()
      ? `h-8 rounded-md border border-destructive px-2 text-sm text-foreground ${INPUT_SELECTION}`
      : `h-8 rounded-md border border-input px-2 text-sm text-foreground ${INPUT_SELECTION}`;
  return (
    <View class="gap-1">
      <Text class="text-xs text-muted-foreground">{field.label}</Text>
      {field.options === null ? (
        <Input
          testID={`template-field-${field.name}`}
          class={inputClass()}
          defaultValue={props.value()}
          placeholder={field.placeholder}
          autoFocus={props.autoFocus}
          onChange={(e) => props.onChange(e.value)}
          onFocus={() => props.onFocus()}
        />
      ) : (
        <Combobox
          inputTestID={`template-field-${field.name}`}
          accessibilityLabel={field.label}
          items={field.options.map((option) => ({ value: option.value, title: option.label }))}
          value={props.value() === "" ? [] : [props.value()]}
          placeholder={field.placeholder || "選択..."}
          // Comboboxの入力欄は横並びの中に置かれ、flex-1が無いと文字の幅まで縮む
          inputClass={`flex-1 ${inputClass()}`}
          popupClass="max-h-64 rounded-md border border-border bg-popover p-1 shadow-md"
          itemClass="cursor-pointer rounded-sm px-2 py-1 text-sm text-popover-foreground focus:bg-accent"
          empty={<Text class="px-2 py-1 text-sm text-muted-foreground">候補がありません</Text>}
          onChange={(e) => props.onChange(e.value[0] ?? "")}
          onOpen={() => props.onFocus()}
        />
      )}
      <If when={field.error}>
        {(error) => <Text class="text-xs text-destructive">{error()}</Text>}
      </If>
    </View>
  );
}

function Preview(props: {
  template: PreparedCommandTemplate;
  values: () => Record<string, string>;
  focused: () => string | null;
}) {
  const quoteOf = new Map(props.template.fields.map((field) => [field.name, field.quote]));
  // 地の文は語ごとに分け、行末で語の途中が切れないようにする
  const pieces = parseCommandTemplate(props.template.command).flatMap(
    (segment): CommandTemplateSegment[] =>
      segment.kind === "text"
        ? segment.text
            .split(/\s+/u)
            .filter((word) => word !== "")
            .map((word) => ({ kind: "text", text: word }))
        : [segment],
  );
  return (
    <View
      accessibilityLabel="送るコマンド"
      class="mx-5 flex-row flex-wrap gap-x-1.5 gap-y-1 rounded-md border border-border bg-muted px-3 py-2"
    >
      <Each of={pieces}>
        {(piece) => {
          const p = piece();
          if (p.kind === "text") {
            return <Text class="font-mono text-sm text-muted-foreground">{p.text}</Text>;
          }
          const value = () => props.values()[p.name] ?? "";
          const shown = () => {
            if (value() === "") return `<${p.name}>`;
            return quoteOf.get(p.name) === false ? value() : quoteShellArg(value());
          };
          return (
            <Text
              class={
                props.focused() === p.name
                  ? "rounded-xs bg-primary/20 px-1 font-mono text-sm text-foreground"
                  : "rounded-xs bg-warning/10 px-1 font-mono text-sm text-warning"
              }
            >
              {shown()}
            </Text>
          );
        }}
      </Each>
    </View>
  );
}

export function CommandTemplateDialog(props: CommandTemplateDialogProps) {
  // 選択肢が届いたら、欄の初期値を入れ直す
  const values = linkedSignal(() => initialValues(props.template()));
  const focused = signal<string | null>(null);
  // 空のまま送ろうとするまでは空欄を責めない（開いた直後から赤くすると入力の邪魔になる）
  const attempted = signal(false);

  const submit = (action: CommandTemplateAction) => {
    const template = props.template();
    if (!template) return;
    const empty = emptyFieldNames(
      template.fields.map((field) => field.name),
      values(),
    );
    if (empty.length > 0) {
      attempted.set(true);
      return;
    }
    props.onSubmit(values(), action);
  };
  // 欄にフォーカスがあってもダイアログのキーとして取る
  const options = { when: "always", overFocused: true } as const;
  cleanup(keymap.bind("mod+enter", () => submit("paste"), options));
  cleanup(keymap.bind("mod+shift+enter", () => submit("run"), options));
  cleanup(keymap.bind("mod+shift+c", () => submit("copy"), options));

  const mod = props.modKeyLabel;
  return (
    <Dialog
      animation="none"
      class="m-auto w-2xl overflow-hidden rounded-lg border border-border bg-popover shadow-lg"
      backdropClass="bg-background/40"
      accessibilityLabel="コマンドテンプレート"
      onOpenChange={(e) => {
        if (!e.open) props.onCancel();
      }}
    >
      <View class="flex-row items-start gap-3 px-5 pt-5 pb-4">
        <View class="size-8 items-center justify-center rounded-md bg-primary/15">
          <Icon icon={lucideIcon("square-terminal") ?? CircleQuestionMark} color="primary" />
        </View>
        <View class="flex-1 gap-1">
          <Text class="text-base text-popover-foreground">
            {props.template()?.name ?? "テンプレート"}
          </Text>
          <If when={props.template()?.description}>
            {(description) => <Text class="text-sm text-muted-foreground">{description()}</Text>}
          </If>
        </View>
      </View>
      <If when={props.template()}>
        {(template) => {
          const focusName = initialFocusName(template());
          return (
            <View>
              <Preview template={template()} values={values} focused={focused} />
              <View class="gap-4 px-5 pt-4 pb-2">
                <Each of={template().fields} key={(field) => field.name}>
                  {(field) => (
                    <FieldRow
                      field={field()}
                      value={() => values()[field().name] ?? ""}
                      invalid={() => attempted() && (values()[field().name] ?? "") === ""}
                      autoFocus={field().name === focusName}
                      onChange={(value) => values.update((v) => ({ ...v, [field().name]: value }))}
                      onFocus={() => focused.set(field().name)}
                    />
                  )}
                </Each>
              </View>
            </View>
          );
        }}
      </If>
      <If when={props.template() === null}>
        {() => <Text class="px-5 pb-6 text-sm text-muted-foreground">候補を読み込み中…</Text>}
      </If>
      <View class="mt-3 flex-row items-center gap-2 border-t border-border px-5 py-3">
        <Text class="flex-1 text-xs text-muted-foreground">Tab 次の欄</Text>
        <View
          class={`${BUTTON_CLASS} hover:bg-accent`}
          accessibilityLabel="コピー"
          onPress={() => submit("copy")}
        >
          <Text class="text-xs text-popover-foreground">コピー</Text>
          <Text class="text-xs text-muted-foreground">{`${mod}+Shift+C`}</Text>
        </View>
        <View
          class={`${BUTTON_CLASS} hover:bg-accent`}
          accessibilityLabel="貼って実行"
          onPress={() => submit("run")}
        >
          <Text class="text-xs text-popover-foreground">貼って実行</Text>
          <Text class="text-xs text-muted-foreground">{`${mod}+Shift+Enter`}</Text>
        </View>
        <View
          class={`${BUTTON_CLASS} border-primary bg-primary`}
          accessibilityLabel="貼り付け"
          onPress={() => submit("paste")}
        >
          <Text class="text-xs text-primary-foreground">貼り付け</Text>
          <Text class="text-xs text-primary-foreground">{`${mod}+Enter`}</Text>
        </View>
      </View>
    </Dialog>
  );
}
