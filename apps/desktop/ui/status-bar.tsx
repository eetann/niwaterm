// ウィンドウ下端のステータスバー（設定のstatusBar）。部品の値はコアのcreateStatusBarが
// 設定のrenderを呼んで作り、ここはそれを並べて出す。builtin:modeだけはキー入力の状態から描く。
// contentを返す部品はUI部品で描く。htmlを返す部品は、nshがHTMLを描けないためよく使うタグだけUI部品へ写して出す。

import type {
  ResolvedStatusBarConfig,
  ResolvedStatusBarItem,
  StatusBarContext,
  StatusBarSection,
  StatusBarValue,
} from "@niwaterm/config";
import { cleanup, computed, effect, signal, Text, untracked, View } from "nsh";
import type { StatusBarOps } from "../../../packages/core/ipc-handler";
import { resolvedStatusBarConfigOf, type StatusBarHandle } from "../../../packages/core/status-bar";
import { statusBarContextOf } from "../../../packages/core/tab-context";
import type { AppConfig } from "../config/app-config";
import type { AppState } from "../layout/app-state";
import { Hint } from "./hint";
import { loadUiState, saveUiState } from "./ui-state";
import { UiContentView } from "./ui-node";
import { contentOrHtml } from "./ui-node-model";

/** builtin:modeで出すキー入力のモード */
export type StatusBarMode = "normal" | "prefix" | "copy";

const MODE_LABELS: Record<StatusBarMode, string> = {
  normal: "NORMAL",
  prefix: "PREFIX",
  copy: "COPY",
};

const SECTIONS: readonly StatusBarSection[] = ["left", "center", "right"];

/** nsh版は1ウィンドウなので、部品の評価もこの1つの窓口で行う */
const WINDOW_ID = "main";

const STATUS_BAR_DISABLED_ERROR = "statusBar is disabled in config (statusBar: false)";

const loadHidden = () => loadUiState().statusBarHidden === true;
const saveHidden = (hidden: boolean) => saveUiState({ statusBarHidden: hidden });

export interface StatusBarState {
  config: () => ResolvedStatusBarConfig;
  values: () => Record<string, StatusBarValue>;
  hidden: () => boolean;
  /** CLIの`niwa status-bar`と、toggle-status-bar・refresh-status-barのキーバインド */
  ops: StatusBarOps;
  run(itemId: string): void;
  /** 状況が変わっていなくても部品を評価し直す（homeDirOfの答えが後から変わったときなど） */
  refresh(): void;
}

export function useStatusBar(
  app: AppState,
  config: AppConfig,
  homeDirOf: (ctx: StatusBarContext) => string,
): StatusBarState {
  const values = signal<Record<string, StatusBarValue>>({});
  const hidden = signal(loadHidden());
  const resolved = computed(() => resolvedStatusBarConfigOf(config.resolved().statusBar));
  let handle: StatusBarHandle | null = null;

  // 設定を読み直したら作り直す
  effect(() => {
    const next = config.resolved();
    const created = config.createStatusBar(next, {
      send: (_windowId, v) => values.set(v),
      homeDirOf,
      hidden: untracked(hidden),
    });
    handle = created;
    // 評価はsendでvaluesへ書く。設定の変化に応じて評価を始めるのはこの効果の役目なので、追跡の外で書く
    untracked(() =>
      created.update(WINDOW_ID, statusBarContextOf(WINDOW_ID, app.manager.snapshot())),
    );
    return () => {
      created.dispose();
      if (handle === created) handle = null;
    };
  });

  // タブ・Board・cwdなど、部品が読む状況が変わったら評価し直す（変わっていなければコアが何もしない）
  effect(() => {
    app.revision();
    untracked(() =>
      handle?.update(WINDOW_ID, statusBarContextOf(WINDOW_ID, app.manager.snapshot())),
    );
  });
  cleanup(() => handle?.dispose());

  const enabled = () => handle !== null && resolved().visible;
  const ops: StatusBarOps = {
    refresh(itemId) {
      if (!enabled() || !handle) return { ok: false, error: STATUS_BAR_DISABLED_ERROR };
      if (handle.refresh(itemId)) return { ok: true };
      const { sections } = resolved();
      const ids = SECTIONS.flatMap((s) => sections[s].map((item) => item.id));
      return {
        ok: false,
        error: `status bar item not found: ${itemId} (available: ${ids.join(", ")})`,
      };
    },
    toggle(visible) {
      if (!enabled() || !handle) return { ok: false, error: STATUS_BAR_DISABLED_ERROR };
      const nextHidden = visible === undefined ? !hidden() : !visible;
      if (hidden() !== nextHidden) {
        hidden.set(nextHidden);
        saveHidden(nextHidden);
      }
      handle.setHidden(nextHidden);
      return { ok: true, visible: !nextHidden };
    },
  };

  return {
    config: resolved,
    values,
    hidden,
    ops,
    refresh() {
      handle?.refresh();
    },
    run(itemId) {
      handle?.run(WINDOW_ID, itemId).catch((err: unknown) => {
        console.error(`[statusBar] ${itemId}のrunが失敗しました: ${String(err)}`);
      });
    },
  };
}

/** 部品1つに出す中身。contentが空でなければtextの代わりにそれを出す */
interface ItemDisplay {
  text: string;
  content: StatusBarValue["content"];
  tooltip: string;
  color: string;
}

function displayOf(
  item: ResolvedStatusBarItem,
  value: StatusBarValue | undefined,
  mode: StatusBarMode,
): ItemDisplay | null {
  if (item.kind === "mode") {
    return { text: MODE_LABELS[mode], content: [], tooltip: "", color: "" };
  }
  if (!value) return null;
  const content = contentOrHtml(value.content, value.text, value.html);
  if (value.text === "" && content.length === 0) return null;
  return { text: value.text, content, tooltip: value.tooltip, color: value.color };
}

function StatusBarItem(props: {
  state: StatusBarState;
  item: ResolvedStatusBarItem;
  mode: () => StatusBarMode;
  onRefocus?: () => void;
}) {
  const { item } = props;
  const display = () => displayOf(item, props.state.values()[item.id], props.mode());
  const textClass =
    item.kind === "mode" ? "text-xs font-semibold text-primary" : "text-xs text-muted-foreground";
  return (
    <If when={display()}>
      {(d) => (
        <View
          class={`flex-row items-center gap-1 ${textClass}${item.clickable ? " cursor-pointer" : ""}`}
          accessibilityLabel={d().tooltip || undefined}
          tooltip={d().tooltip !== "" ? <Hint label={d().tooltip} /> : undefined}
          onPress={item.clickable ? () => props.state.run(item.id) : undefined}
        >
          {/* colorは文字にだけ当てる。UI部品の色はtone・classで決める */}
          <If
            when={d().content.length > 0 ? d().content : null}
            else={<Text style={d().color ? { color: d().color } : undefined}>{d().text}</Text>}
          >
            {(content) => (
              <UiContentView
                content={content}
                size="xs"
                iconColor="muted-foreground"
                menuPlacement="top"
                onAction={props.onRefocus}
              />
            )}
          </If>
        </View>
      )}
    </If>
  );
}

export function StatusBar(props: {
  state: StatusBarState;
  mode: () => StatusBarMode;
  /** UI部品のボタン・メニューを操作した後に端末へ入力を戻す */
  onRefocus?: () => void;
}) {
  const { state } = props;
  const visible = () => state.config().visible && !state.hidden();
  return (
    <If when={visible()}>
      {() => (
        <View class="h-6 flex-row items-center justify-between gap-4 border-t border-border bg-chrome px-2">
          <Each of={SECTIONS}>
            {(section) => (
              <View class="flex-row items-center gap-3">
                {/* keyは付けない。idで表示を使い回すと、設定を読み直して中身（runの有無・ビルトインかどうか等）が
                    変わっても、同じidの部品は前の設定のまま残る */}
                <Each of={state.config().sections[section()]}>
                  {(item) => (
                    <StatusBarItem
                      state={state}
                      item={item()}
                      mode={props.mode}
                      onRefocus={props.onRefocus}
                    />
                  )}
                </Each>
              </View>
            )}
          </Each>
        </View>
      )}
    </If>
  );
}
