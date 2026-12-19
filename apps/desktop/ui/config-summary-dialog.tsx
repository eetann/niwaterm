// 今効いている設定の一覧（`niwa config show`と同じ中身）。設定したのに効かないときに、
// 既定値へ落とした項目と読み込みの失敗を先に見せる。

import { Scroll, Text, View } from "nsh";
import { Dialog } from "nsh/base";
import type { ConfigSummary } from "../../../packages/core/config-summary";

export interface ConfigSummaryDialogProps {
  summary: () => ConfigSummary;
  onClose: () => void;
}

export function ConfigSummaryDialog(props: ConfigSummaryDialogProps) {
  const summary = () => props.summary();
  const status = () => {
    const s = summary();
    if (s.loadError !== null) {
      return s.configFileLoaded ? "読み込めた頃の設定で動いています" : "読み込めませんでした";
    }
    return s.configFileLoaded ? "読み込み済み" : "ファイルが無いので既定値です";
  };
  return (
    <Dialog
      animation="none"
      class="m-auto h-4/5 w-2xl overflow-hidden rounded-lg border border-border bg-popover shadow-lg"
      backdropClass="bg-background/40"
      accessibilityLabel="設定"
      onOpenChange={(e) => {
        if (!e.open) props.onClose();
      }}
    >
      <View class="gap-1 border-b border-border px-5 py-4">
        <Text class="text-base text-popover-foreground">設定</Text>
        <Text class="font-mono text-xs text-muted-foreground">{summary().configFile}</Text>
        <Text
          class={summary().loadError === null ? "text-xs text-success" : "text-xs text-destructive"}
        >
          {status()}
        </Text>
        <If when={summary().loadError}>
          {(error) => <Text class="font-mono text-xs text-destructive">{error()}</Text>}
        </If>
      </View>
      <Scroll class="flex-1">
        <View class="gap-4 px-5 py-4">
          <If when={summary().diagnostics.length > 0}>
            {() => (
              <View class="gap-1 rounded-md border border-warning/40 bg-warning/10 p-3">
                <Text class="text-sm text-warning">既定値へ落とした・無視した項目</Text>
                <Each of={summary().diagnostics}>
                  {(d) => (
                    <Text class="font-mono text-xs text-popover-foreground">
                      {`${d().scope}: ${d().message}`}
                    </Text>
                  )}
                </Each>
              </View>
            )}
          </If>
          <Each of={summary().sections} key={(section) => section.name}>
            {(section) => (
              <View class="gap-1">
                <Text class="text-sm text-popover-foreground">{section().name}</Text>
                <Each of={section().entries} key={(entry) => entry.key}>
                  {(entry) => (
                    <View class="flex-row items-start gap-3 rounded-sm px-2 py-0.5 hover:bg-accent/40">
                      <Text class="w-48 font-mono text-xs text-muted-foreground">
                        {entry().key}
                      </Text>
                      <View class="flex-1 flex-row flex-wrap items-center gap-1">
                        <Each of={entry().swatches ?? []}>
                          {(color) => (
                            <View
                              class="size-3 rounded-xs border border-border"
                              style={{ backgroundColor: color() }}
                            />
                          )}
                        </Each>
                        <Text class="font-mono text-xs text-popover-foreground">
                          {entry().value}
                        </Text>
                        <If when={entry().note}>
                          {(note) => <Text class="text-xs text-muted-foreground">{note()}</Text>}
                        </If>
                      </View>
                    </View>
                  )}
                </Each>
              </View>
            )}
          </Each>
        </View>
      </Scroll>
    </Dialog>
  );
}
