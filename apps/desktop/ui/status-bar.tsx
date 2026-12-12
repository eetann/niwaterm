// ウィンドウ下端のステータスバー（設定のstatusBar）。部品の値はコアのcreateStatusBarが
// 設定のrenderを呼んで作り、ここはそれを並べて出す。builtin:modeだけはキー入力の状態から描く。
// htmlを返す部品は、nshがHTMLを描けないためタグを除いた文字で出す。

import type { ResolvedStatusBarConfig, StatusBarSection, StatusBarValue } from "@niwaterm/config";
import { cleanup, effect, signal, Text, untracked, View } from "nsh";
import { AppInfo } from "niwaterm-native";
import type { StatusBarOps } from "../../../src/core/ipc-handler";
import { createStatusBar, type StatusBarHandle } from "../../../src/core/status-bar";
import { statusBarContextOf } from "../../../src/core/tab-context";
import type { AppConfig } from "../config/app-config";
import type { AppState } from "../layout/app-state";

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

/** キーバインド・CLIで切り替えた表示状態。設定の値ではないので、状態ディレクトリへ別に残す */
const UI_STATE_FILE = "ui-state.json";

const STATUS_BAR_DISABLED_ERROR = "statusBar is disabled in config (statusBar: false)";

function loadHidden(): boolean {
  try {
    const text = AppInfo.readStateFile(UI_STATE_FILE);
    if (text === null) return false;
    const data = JSON.parse(text) as Record<string, unknown>;
    return data["version"] === 1 && data["statusBarHidden"] === true;
  } catch {
    return false;
  }
}

function saveHidden(hidden: boolean): void {
  try {
    const text = `${JSON.stringify({ version: 1, statusBarHidden: hidden }, null, 2)}\n`;
    AppInfo.writeStateFile(UI_STATE_FILE, text);
  } catch (err) {
    console.error(`[statusBar] 表示状態を保存できませんでした: ${String(err)}`);
  }
}

/** nshはHTMLを描けないので、htmlを返す部品はタグを除いた文字で出す */
export function stripTags(html: string): string {
  return html.replace(/<[^>]*>/gu, "");
}

export interface StatusBarState {
  config: () => ResolvedStatusBarConfig;
  values: () => Record<string, StatusBarValue>;
  hidden: () => boolean;
  /** CLIの`niwa status-bar`と、toggle-status-bar・refresh-status-barのキーバインド */
  ops: StatusBarOps;
  run(itemId: string): void;
}

export function useStatusBar(
  app: AppState,
  config: AppConfig,
  homeDir: () => string,
): StatusBarState {
  const values = signal<Record<string, StatusBarValue>>({});
  const hidden = signal(loadHidden());
  const resolved = signal<ResolvedStatusBarConfig>({
    visible: false,
    css: "",
    sections: { left: [], center: [], right: [] },
  });
  let handle: StatusBarHandle | null = null;

  // 設定を読み直したら作り直す
  effect(() => {
    const next = config.resolved();
    const created = createStatusBar(next.statusBar, next.niwa, {
      send: (_windowId, v) => values.set(v),
      homeDirOf: () => homeDir(),
      hidden: untracked(hidden),
    });
    handle = created;
    resolved.set(created.resolved());
    created.update(WINDOW_ID, statusBarContextOf(WINDOW_ID, app.manager.snapshot()));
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
    run(itemId) {
      handle?.run(WINDOW_ID, itemId).catch((err: unknown) => {
        console.error(`[statusBar] ${itemId}のrunが失敗しました: ${String(err)}`);
      });
    },
  };
}

export function StatusBar(props: { state: StatusBarState; mode: () => StatusBarMode }) {
  const { state } = props;
  const visible = () => state.config().visible && !state.hidden();
  return (
    <If when={visible()}>
      {() => (
        <View class="h-6 flex-row items-center justify-between gap-4 border-t border-border bg-chrome px-2">
          <Each of={SECTIONS}>
            {(section) => (
              <View class="flex-row items-center gap-3">
                <Each of={state.config().sections[section()]} key={(item) => item.id}>
                  {(item) => {
                    const value = () => state.values()[item().id];
                    const text = () => {
                      if (item().kind === "mode") return MODE_LABELS[props.mode()];
                      const v = value();
                      if (!v) return "";
                      return v.text !== "" ? v.text : stripTags(v.html);
                    };
                    return (
                      <If when={text() !== ""}>
                        {() => (
                          <View
                            accessibilityLabel={value()?.tooltip || undefined}
                            onPress={
                              item().clickable
                                ? () => {
                                    state.run(item().id);
                                  }
                                : undefined
                            }
                          >
                            <Text
                              class={
                                item().kind === "mode"
                                  ? "text-xs font-semibold text-primary"
                                  : "text-xs text-muted-foreground"
                              }
                              style={value()?.color ? { color: value()?.color } : undefined}
                            >
                              {text()}
                            </Text>
                          </View>
                        )}
                      </If>
                    );
                  }}
                </Each>
              </View>
            )}
          </Each>
        </View>
      )}
    </If>
  );
}
