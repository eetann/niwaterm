// 表示中のホストへ繋がっていない間、メインの領域にかける幕。最後に見えていた画面を薄く残したまま、
// 繋ぎ直しの状態と「今すぐ繋ぎ直す」「このPCへ戻る」を出す。幕が押下を受けるので、下の端末は触れない。
// サイドバーは覆わない。切れている間もホストのタブで別のホストへ移れるようにするため

import { Text, View } from "nsh";
import { CircleQuestionMark, Icon, lucideIcon } from "./icons";
import { spinClass } from "./spin";

const BUTTON_CLASS =
  "cursor-pointer h-8 flex-row items-center gap-1.5 rounded-md border px-3 focus:ring-2 focus:ring-ring";
const LOADER_CIRCLE = lucideIcon("loader-circle") ?? CircleQuestionMark;

export interface HostOverlayState {
  name: string;
  status: "connecting" | "connected" | "waiting" | "closed";
  attempt: number;
  error: string | null;
  everConnected: boolean;
}

/** 幕の見出し */
export function hostOverlayTitle(state: HostOverlayState): string {
  if (!state.everConnected) return `${state.name}へ繋いでいます`;
  return state.attempt > 1
    ? `${state.name}へ再接続しています（${state.attempt}回目）`
    : `${state.name}へ再接続しています`;
}

export function HostOverlay(props: {
  state: () => HostOverlayState;
  /** 自分のPCの幕では「このPCへ戻る」を出さない */
  local: boolean;
  /** 左から覆わない幅（サイドバーの幅） */
  inset: () => number;
  onRetry: () => void;
  onBackToLocal: () => void;
}) {
  return (
    <View
      testID="host-overlay"
      class="absolute inset-y-0 right-0 items-center justify-center bg-background/70"
      style={{ left: props.inset() }}
      onPress={() => {}}
    >
      <View class="w-md gap-3 rounded-lg border border-border bg-popover p-5 shadow-lg">
        <View class="flex-row items-center gap-2">
          <View class={spinClass()}>
            <Icon
              icon={LOADER_CIRCLE}
              color={props.state().status === "waiting" ? "warning" : "info"}
              size={16}
            />
          </View>
          <Text class="flex-1 text-base text-popover-foreground">
            {hostOverlayTitle(props.state())}
          </Text>
        </View>
        <If when={props.state().error}>
          {(error) => <Text class="text-sm text-muted-foreground">{error()}</Text>}
        </If>
        <If when={!props.local}>
          {() => (
            <Text class="text-xs text-muted-foreground">
              繋がらないときは、ホストPCが起きているか、Tailscaleに繋がっているかを確かめてください
            </Text>
          )}
        </If>
        <View class="flex-row justify-end gap-2 pt-1">
          <If when={!props.local}>
            {() => (
              <View
                testID="host-overlay-back"
                class={`${BUTTON_CLASS} border-input hover:bg-accent`}
                accessibilityLabel="このPCへ戻る"
                onPress={() => props.onBackToLocal()}
              >
                <Text class="text-sm text-popover-foreground">このPCへ戻る</Text>
              </View>
            )}
          </If>
          <View
            testID="host-overlay-retry"
            class={`${BUTTON_CLASS} border-primary bg-primary hover:bg-primary/90`}
            accessibilityLabel="今すぐ繋ぎ直す"
            onPress={() => props.onRetry()}
          >
            <Text class="text-sm text-primary-foreground">今すぐ繋ぎ直す</Text>
          </View>
        </View>
      </View>
    </View>
  );
}
