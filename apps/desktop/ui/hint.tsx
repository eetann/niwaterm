// ボタンのツールチップ。何をするかと、割り当てたキーを並べて出す。

import { Text } from "nsh";
import { Tooltip } from "nsh/base";

const TOOLTIP_CLASS =
  "flex-row items-center gap-2 rounded-md border border-border bg-popover px-2 py-1 shadow-md";

export function Hint(props: { label: string; shortcut?: string }) {
  return (
    <Tooltip class={TOOLTIP_CLASS} placement="bottom">
      <Text class="text-xs text-popover-foreground">{props.label}</Text>
      <If when={props.shortcut !== undefined}>
        {() => <Text class="text-xs text-muted-foreground">{props.shortcut}</Text>}
      </If>
    </Tooltip>
  );
}

/** ツールバーに並べるアイコンだけのボタンの見た目 */
export const ICON_BUTTON_CLASS =
  "cursor-pointer size-5 items-center justify-center rounded-sm hover:bg-accent";
