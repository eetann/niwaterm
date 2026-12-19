// 設定のniwa.ui.dialog・sheetで出す、UI部品で組んだダイアログと端から出る板。
// 入力部品の値はここで持ち、閉じたときにまとめて返す。中身はupdateで差し替えられ、入力済みの値は
// 同じnameの部品が残っていれば引き継ぐ（packages/core/ui-form.ts）。1度に開くのは1つで、次を開くと前のものはnullで閉じる。
// 出したときにフォーカスしていたウィンドウへ載せ、閉じたら端末へ入力を戻す。

import type {
  NiwaUiDialogResult,
  UiDialogAction,
  UiElement,
  UiFormValue,
  UiFormValues,
  UiTone,
} from "@niwaterm/config";
import { cleanup, effect, keymap, type Signal, signal, Text, untracked, View } from "nsh";
import { Button, Dialog, Sheet } from "nsh/base";
import type { JSX } from "nsh/jsx-runtime";
import type {
  NiwaUiDialogControl,
  NiwaUiDialogKind,
  NiwaUiDialogRequest,
} from "../../../packages/core/niwa-ui";
import { collectDefaults, mergeValues } from "../../../packages/core/ui-form";
import { type UiFormContext, UiContentView } from "./ui-node";
import {
  BUTTON_SIZE_CLASS,
  buttonStyle,
  buttonVariant,
  TEXT_SIZE_CLASS,
  toTone,
} from "./ui-node-model";

interface OpenDialog {
  id: number;
  windowId: string;
  kind: NiwaUiDialogKind;
  tree: Signal<UiElement>;
  values: Signal<UiFormValues>;
  request: NiwaUiDialogRequest;
  finish(result: NiwaUiDialogResult | null): void;
}

export interface UiDialogs {
  /** ウィンドウ`windowId`に開く */
  open(windowId: string, request: NiwaUiDialogRequest): NiwaUiDialogControl;
  /** ウィンドウ`windowId`のダイアログを描く部品。ウィンドウの中身の最後に置く */
  View: (props: { windowId: string }) => JSX.Element;
}

const DIALOG_WIDTH = { sm: "w-80", md: "w-md", lg: "w-2xl" } as const;
const SHEET_CLASS = {
  left: "h-full w-96 border-r",
  right: "h-full w-96 border-l",
  top: "w-full border-b",
  bottom: "w-full border-t",
} as const;

type DialogProps = Extract<UiElement, { $ui: "dialog" | "sheet" }>["props"];

function actionsOf(props: DialogProps): UiDialogAction[] {
  if (!Array.isArray(props.actions)) return [];
  return props.actions.filter(
    (a): a is UiDialogAction => typeof a === "object" && a !== null && typeof a.id === "string",
  );
}

/** 下端のボタンの見た目。既定は先頭（cancel以外）がprimaryの塗り、ほかは枠線 */
function actionLook(action: UiDialogAction, index: number) {
  const lead = index === 0 && action.id !== "cancel";
  const tone: UiTone = toTone(action.tone, lead ? "primary" : "default");
  const variant =
    action.variant === undefined ? (lead ? "solid" : "outline") : buttonVariant(action.variant);
  return buttonStyle(variant, tone);
}

function actionLabel(action: UiDialogAction): string {
  if (typeof action.label === "string") return action.label;
  return action.id === "cancel" ? "キャンセル" : action.id;
}

export function createUiDialogs(options: { refocus(): void }): UiDialogs {
  const current = signal<OpenDialog | null>(null);
  let seq = 0;

  return {
    open(windowId, request) {
      untracked(current)?.finish(null);
      const id = ++seq;
      let resolve: (result: NiwaUiDialogResult | null) => void = () => {};
      const result = new Promise<NiwaUiDialogResult | null>((r) => (resolve = r));
      let done = false;
      const entry: OpenDialog = {
        id,
        windowId,
        kind: request.kind,
        tree: signal(request.tree),
        values: signal(collectDefaults(request.tree)),
        request,
        finish(value) {
          if (done) return;
          done = true;
          if (untracked(current)?.id === id) {
            current.set(null);
            options.refocus();
          }
          resolve(value);
        },
      };
      current.set(entry);
      return {
        result,
        update(tree) {
          if (done) return;
          entry.tree.set(tree);
          entry.values.set(mergeValues(untracked(entry.values), tree));
        },
        close: () => entry.finish(null),
      };
    },
    View(props) {
      return (
        <If when={current()?.windowId === props.windowId ? current() : null}>
          {(open) => <DialogView open={open()} />}
        </If>
      );
    },
  };
}

function DialogView(props: { open: OpenDialog }) {
  const { open } = props;
  const root = () => open.tree();
  const p = () => root().props as DialogProps;
  const actions = () => actionsOf(p());
  const submitAction = () => actions().find((a) => a.id !== "cancel");
  const finishWith = (action: string) =>
    open.finish({ action, values: { ...untracked(open.values) } });
  const form: UiFormContext = {
    value: (name) => open.values()[name],
    set(name: string, value: UiFormValue) {
      const next = { ...untracked(open.values), [name]: value };
      open.values.set(next);
      open.request.onChange({ ...next }, name);
    },
    submit() {
      const action = submitAction();
      if (action) finishWith(action.id);
    },
  };
  // 入力欄にフォーカスがある間、DialogはEscを入力欄に譲るので、ここで受けて閉じる
  effect(() =>
    keymap.bind("escape", () => open.finish(null), { when: "always", overFocused: true }),
  );
  cleanup(() => open.finish(null));

  const body = () => (
    <View class="gap-3">
      <If when={typeof p().title === "string" ? p().title : null}>
        {(title) => <Text class="text-base font-semibold text-popover-foreground">{title()}</Text>}
      </If>
      <If when={typeof p().description === "string" ? p().description : null}>
        {(description) => <Text class="text-sm text-muted-foreground">{description()}</Text>}
      </If>
      <View class="gap-3 text-sm text-popover-foreground">
        <UiContentView content={() => root().children} size="sm" form={form} />
      </View>
      <View class="flex-row justify-end gap-2 pt-1">
        <If
          when={actions().length > 0 ? actions() : null}
          else={
            <Button
              class={`cursor-pointer flex-row items-center justify-center ${BUTTON_SIZE_CLASS.md} ${buttonStyle("outline", "default").box} ${TEXT_SIZE_CLASS.sm}`}
              accessibilityLabel="閉じる"
              onPress={() => open.finish(null)}
            >
              <Text class="text-popover-foreground">閉じる</Text>
            </Button>
          }
        >
          {(list) => (
            <Each of={list()}>
              {(action, index) => {
                const look = actionLook(action(), index());
                return (
                  <Button
                    testID={`ui-dialog-action-${action().id}`}
                    class={`cursor-pointer flex-row items-center justify-center ${BUTTON_SIZE_CLASS.md} ${look.box} ${TEXT_SIZE_CLASS.sm}`}
                    accessibilityLabel={actionLabel(action())}
                    onPress={() => finishWith(action().id)}
                  >
                    <Text class={look.text}>{actionLabel(action())}</Text>
                  </Button>
                );
              }}
            </Each>
          )}
        </If>
      </View>
    </View>
  );

  if (open.kind === "sheet" || root().$ui === "sheet") {
    const side = () => {
      const s = (p() as { side?: unknown }).side;
      return s === "left" || s === "top" || s === "bottom" ? s : "right";
    };
    return (
      <Sheet
        open
        side={side()}
        closeOnSwipe={false}
        popupClass={`gap-3 border-border bg-popover p-5 shadow-lg ${SHEET_CLASS[side()]}`}
        backdropClass="bg-background/40"
        accessibilityLabel={typeof p().title === "string" ? p().title : "シート"}
        onOpenChange={(e) => {
          if (!e.open) open.finish(null);
        }}
      >
        {body()}
      </Sheet>
    );
  }
  const size = () => {
    const s = p().size;
    return s === "sm" || s === "lg" ? s : "md";
  };
  return (
    <Dialog
      animation="none"
      class={`m-auto max-h-full gap-3 rounded-lg border border-border bg-popover p-5 shadow-lg ${DIALOG_WIDTH[size()]}`}
      backdropClass="bg-background/40"
      accessibilityLabel={typeof p().title === "string" ? p().title : "ダイアログ"}
      onOpenChange={(e) => {
        if (!e.open) open.finish(null);
      }}
    >
      {body()}
    </Dialog>
  );
}
