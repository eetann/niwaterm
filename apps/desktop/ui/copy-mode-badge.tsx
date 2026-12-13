// コピーモード中の端末の右下に出す印。検索文字列の入力中はそのプロンプト、知らせがあればそれも出す

import { Text, View } from "nsh";
import { copyModeStatuses } from "../terminal/session";

/** セッション`sessionId`がコピーモード中か */
export function inCopyMode(sessionId: number): boolean {
  return copyModeStatuses()[sessionId] !== undefined;
}

export function CopyModeBadge(props: { sessionId: () => number }) {
  const status = () => copyModeStatuses()[props.sessionId()];
  return (
    <If when={status()}>
      {(s) => (
        <View
          testID="copy-mode-badge"
          class="absolute right-2 bottom-2 flex-row items-center gap-2 rounded-md border border-border bg-popover px-2 py-0.5 shadow-md"
          style={{ pointerEvents: "none" }}
        >
          <Text class="text-xs font-semibold text-primary">COPY</Text>
          <If when={s().searchPrompt}>
            {(prompt) => <Text class="font-mono text-xs text-popover-foreground">{prompt()}</Text>}
          </If>
          <If when={s().message}>
            {(message) => <Text class="text-xs text-warning">{message()}</Text>}
          </If>
        </View>
      )}
    </If>
  );
}
