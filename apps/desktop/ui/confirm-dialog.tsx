// 確認ダイアログ。破壊的な操作（タブの再起動・Boardを閉じる・ワークツリーの削除など）と、設定のniwa.ui.confirmで出す。
// キーバインドからもマウスからも開くので、y/n（Escでキャンセル）のキーとボタンのどちらでも済ませられる。
// 選択肢のチェックボックスも、それぞれに割り当てた1文字のキーで切り替えられる。

import { cleanup, keymap, signal, Text, type ViewRef, View } from "nsh";
import { Checkbox, Dialog } from "nsh/base";
import { Check, Icon, lucideIcon, CircleQuestionMark } from "./icons";

/** 実行と一緒に選ばせる追加のオプション */
export interface ConfirmOption {
  id: string;
  label: string;
  description?: string;
  /** 切り替える1文字のキー（小文字）。y/nとは重ねない */
  shortcut: string;
  /** 開いた時点で選んでおくか */
  defaultChecked?: boolean;
}

/** 選択肢のidごとの選択状態 */
export type ConfirmChecked = Record<string, boolean>;

export interface ConfirmRequest {
  title: string;
  description?: string;
  /** 取り返しのつかない操作。見出しへ警告のアイコンを出す */
  danger?: boolean;
  /**
   * 知らせるだけの警告。キャンセルのボタンを出さず、見出しへ警告のアイコンを出す。
   * 閉じ方（ボタン・y・n・Esc）を問わず、答えはキャンセルと同じnullになる
   */
  alert?: boolean;
  /** 実行のボタンの文言。省略時は「実行」（alertなら「閉じる」） */
  okLabel?: string;
  options?: ConfirmOption[];
}

export interface ConfirmDialogProps extends ConfirmRequest {
  onConfirm(checked: ConfirmChecked): void;
  onCancel(): void;
}

const BUTTON_CLASS =
  "cursor-pointer h-8 flex-row items-center gap-1.5 rounded-md border px-3 focus:ring-2 focus:ring-ring";

/** ボタン・選択肢に添える、対応するキー */
function Kbd(props: { label: string; tone?: "muted" | "destructive" | "primary" }) {
  const box = {
    muted: "bg-muted",
    destructive: "bg-destructive/20",
    primary: "bg-primary-foreground/20",
  };
  const ink = {
    muted: "text-muted-foreground",
    destructive: "text-destructive",
    primary: "text-primary-foreground",
  };
  const tone = props.tone ?? "muted";
  return (
    <View class={`rounded-xs px-1 ${box[tone]}`}>
      <Text class={`text-xs ${ink[tone]}`}>{props.label}</Text>
    </View>
  );
}

export function ConfirmDialog(props: ConfirmDialogProps) {
  const checked = signal<ConfirmChecked>(
    Object.fromEntries((props.options ?? []).map((o) => [o.id, o.defaultChecked === true])),
  );
  const toggle = (id: string) => checked.update((c) => ({ ...c, [id]: !c[id] }));
  const cancelButton = signal<ViewRef | null>(null);
  const okButton = signal<ViewRef | null>(null);
  const okLabel = () => props.okLabel ?? (props.alert ? "閉じる" : "実行");
  // alertは閉じるだけなので、y（実行）で閉じてもキャンセル扱いにする
  const confirm = () => (props.alert ? props.onCancel() : props.onConfirm(checked()));
  // ボタンにフォーカスがあってもダイアログのキーとして取る
  const keyOptions = { when: "always", overFocused: true } as const;
  cleanup(keymap.bind("y", confirm, keyOptions));
  cleanup(keymap.bind("n", () => props.onCancel(), keyOptions));
  cleanup(keymap.bind("escape", () => props.onCancel(), keyOptions));
  for (const option of props.options ?? []) {
    cleanup(keymap.bind(option.shortcut, () => toggle(option.id), keyOptions));
  }
  return (
    <Dialog
      animation="none"
      class="m-auto w-md gap-3 rounded-lg border border-border bg-popover p-5 shadow-lg"
      backdropClass="bg-background/40"
      accessibilityLabel={props.title}
      onOpenChange={(e) => {
        if (!e.open) props.onCancel();
      }}
      // Enter・Spaceの誤爆が実行ではなくキャンセルに落ちるよう、キャンセルのボタンへフォーカスを置く
      // alertにはキャンセルが無いので、閉じるボタンへ置く
      onOpen={() => (props.alert ? okButton() : cancelButton())?.focus()}
    >
      <View class="flex-row items-center gap-2">
        <If when={props.danger || props.alert}>
          {() => <Icon icon={lucideIcon("triangle-alert") ?? CircleQuestionMark} color="warning" />}
        </If>
        <Text class="flex-1 text-base text-popover-foreground">{props.title}</Text>
      </View>
      <If when={props.description}>
        {(description) => <Text class="text-sm text-muted-foreground">{description()}</Text>}
      </If>
      <If when={(props.options ?? []).length > 0 ? props.options : null}>
        {(options) => (
          <View class="gap-2">
            <Each of={options()} key={(o) => o.id}>
              {(option) => (
                <Checkbox
                  testID={`confirm-option-${option().id}`}
                  focusable={false}
                  class="cursor-pointer flex-row items-start gap-2"
                  indicatorClass="mt-0.5 size-4 items-center justify-center rounded-sm border border-input checked:border-primary"
                  indicator={
                    checked()[option().id] ? (
                      <Icon icon={Check} color="primary" size={12} />
                    ) : undefined
                  }
                  checked={checked()[option().id] === true}
                  onChange={() => toggle(option().id)}
                >
                  <View class="flex-1 gap-0.5">
                    <View class="flex-row items-center gap-1.5">
                      <Text class="text-sm text-popover-foreground">{option().label}</Text>
                      <Kbd label={option().shortcut} />
                    </View>
                    <If when={option().description}>
                      {(description) => (
                        <Text class="text-xs text-muted-foreground">{description()}</Text>
                      )}
                    </If>
                  </View>
                </Checkbox>
              )}
            </Each>
          </View>
        )}
      </If>
      <View class="flex-row justify-end gap-2 pt-1">
        <If when={!props.alert}>
          {() => (
            <View
              ref={(ref) => cancelButton.set(ref)}
              testID="confirm-cancel"
              class={`${BUTTON_CLASS} border-input hover:bg-accent`}
              accessibilityLabel="キャンセル"
              onPress={() => props.onCancel()}
            >
              <Kbd label="n" />
              <Text class="text-sm text-popover-foreground">キャンセル</Text>
            </View>
          )}
        </If>
        <View
          ref={(ref) => okButton.set(ref)}
          testID="confirm-ok"
          class={
            props.danger
              ? `${BUTTON_CLASS} border-destructive bg-destructive/10 hover:bg-destructive/20`
              : `${BUTTON_CLASS} border-primary bg-primary hover:bg-primary/90`
          }
          accessibilityLabel={okLabel()}
          onPress={confirm}
        >
          <Kbd label="y" tone={props.danger ? "destructive" : "primary"} />
          <Text class={`text-sm ${props.danger ? "text-destructive" : "text-primary-foreground"}`}>
            {okLabel()}
          </Text>
        </View>
      </View>
    </Dialog>
  );
}
