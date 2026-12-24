// サイドバー上端のツールバー（設定のsidebar.toolbar）。部品の値はコアのcreateSidebarToolbarが
// 設定のsource・renderから作り、ここはそれを左右の区画へ並べる。タイトルバーを隠しているときは
// ツールバーがウィンドウのドラッグ領域になる。
// contentを持つ部品はUI部品で描く。htmlを持つ部品は、nshがHTMLを描けないためよく使うタグだけUI部品へ写して出す。

import type {
  KeybindAction,
  ResolvedSidebarToolbarConfig,
  ResolvedSidebarToolbarItem,
  SidebarToolbarSection,
  StatusBarContext,
  StatusBarValue,
} from "@niwaterm/config";
import { cleanup, computed, effect, signal, Text, untracked, View } from "nsh";
import {
  resolvedSidebarToolbarConfigOf,
  type SidebarToolbarHandle,
} from "../../../packages/core/sidebar-toolbar";
import { statusBarContextOf } from "../../../packages/core/tab-context";
import type { AppConfig } from "../config/app-config";
import type { AppState } from "../layout/app-state";
import { Hint } from "./hint";
import { CircleQuestionMark, Icon, lucideIcon } from "./icons";
import { UiContentView } from "./ui-node";
import { contentOrHtml } from "./ui-node-model";

/** nsh版は部品の評価を1つの窓口で行う（ステータスバーと同じ） */
const WINDOW_ID = "main";

const SECTIONS: readonly SidebarToolbarSection[] = ["left", "right"];

/** 何も出ていなくても保つ高さ。タイトルバーを隠したときのドラッグ領域とウィンドウ操作ボタンの置き場 */
export const SIDEBAR_TOOLBAR_HEIGHT = 32;

export interface SidebarToolbarState {
  config: () => ResolvedSidebarToolbarConfig;
  values: () => Record<string, StatusBarValue>;
  /** runを持つ部品が押された */
  run(itemId: string): void;
  /** 状況が変わっていなくても部品を評価し直す（homeDirOfの答えが後から変わったときなど） */
  refresh(): void;
}

export function useSidebarToolbar(
  app: AppState,
  config: AppConfig,
  homeDirOf: (ctx: StatusBarContext) => string,
): SidebarToolbarState {
  const values = signal<Record<string, StatusBarValue>>({});
  const resolved = computed(() => resolvedSidebarToolbarConfigOf(config.resolved().sidebarToolbar));
  let handle: SidebarToolbarHandle | null = null;

  effect(() => {
    const next = config.resolved();
    const created = config.createSidebarToolbar(next, {
      send: (_windowId, v) => values.set(v),
      homeDirOf,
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

  effect(() => {
    app.revision();
    untracked(() =>
      handle?.update(WINDOW_ID, statusBarContextOf(WINDOW_ID, app.manager.snapshot())),
    );
  });
  cleanup(() => handle?.dispose());

  return {
    config: resolved,
    values,
    refresh() {
      handle?.refresh();
    },
    run(itemId) {
      handle?.run(WINDOW_ID, itemId).catch((err: unknown) => {
        console.error(`[sidebar.toolbar] ${itemId}のrunが失敗しました: ${String(err)}`);
      });
    },
  };
}

interface ItemDisplay {
  text: string;
  /** 空でなければtextの代わりにこれを出す */
  content: StatusBarValue["content"];
  tooltip: string;
  color: string;
}

/** 部品に出す中身。source・renderの部品は値が空なら出さない（ステータスバーと同じく詰める） */
function displayOf(
  item: ResolvedSidebarToolbarItem,
  values: Record<string, StatusBarValue>,
): ItemDisplay | null {
  if (!item.dynamic) {
    const content = contentOrHtml(item.content, item.label, item.html);
    return { text: item.label, content, tooltip: item.tooltip, color: item.color };
  }
  const value = values[item.id];
  if (value === undefined) return null;
  const content = contentOrHtml(value.content, value.text, value.html);
  if (value.text === "" && content.length === 0) return null;
  return { text: value.text, content, tooltip: value.tooltip, color: value.color };
}

export interface SidebarToolbarProps {
  state: SidebarToolbarState;
  /** 押された部品のaction（キーバインドのアクション）を行う */
  onAction: (action: KeybindAction) => void;
  /** タイトルバーを隠しているか。ツールバーをドラッグしてウィンドウを動かせるようにする */
  windowDrag: () => boolean;
  /** 左端に重なるウィンドウ操作ボタンの幅（macOSでタイトルバーを隠しているとき）。それ以外は0 */
  controlsInset: () => number;
  /** UI部品のボタン・メニューを操作した後に端末へ入力を戻す */
  onRefocus?: () => void;
}

const ITEM_CLASS = "h-6 min-w-6 flex-row items-center justify-center gap-1 rounded-sm px-1";

function ToolbarItem(props: SidebarToolbarProps & { item: ResolvedSidebarToolbarItem }) {
  const { item } = props;
  if (item.builtin === "command-palette") {
    return (
      <View
        class={`${ITEM_CLASS} cursor-pointer hover:bg-sidebar-accent`}
        accessibilityLabel="コマンドパレットを開く"
        tooltip={<Hint label="コマンドパレットを開く" />}
        onPress={() => props.onAction("command-palette")}
      >
        <Icon icon={lucideIcon("search") ?? CircleQuestionMark} color="muted-foreground" />
      </View>
    );
  }
  const display = () => displayOf(item, props.state.values());
  const pressable = item.runnable || item.action !== null;
  return (
    <If when={display()}>
      {(d) => (
        <View
          testID={`sidebar-toolbar-${item.id}`}
          class={pressable ? `${ITEM_CLASS} cursor-pointer hover:bg-sidebar-accent` : ITEM_CLASS}
          accessibilityLabel={d().tooltip || d().text || item.icon || item.id}
          tooltip={d().tooltip !== "" ? <Hint label={d().tooltip} /> : undefined}
          onPress={
            pressable
              ? () => {
                  if (item.runnable) props.state.run(item.id);
                  else if (item.action !== null) props.onAction(item.action);
                }
              : undefined
          }
        >
          <If when={item.icon !== ""}>
            {() => (
              <Icon
                icon={lucideIcon(item.icon) ?? CircleQuestionMark}
                color="muted-foreground"
                rawColor={d().color || undefined}
                size={12}
              />
            )}
          </If>
          <If when={d().content.length > 0 ? d().content : null}>
            {(content) => (
              // colorは文字（label・text）にだけ当てる。UI部品の色はtone・classで決める
              <View class="flex-row items-center gap-1 text-xs text-muted-foreground">
                <UiContentView
                  content={content}
                  size="xs"
                  iconColor="muted-foreground"
                  onAction={props.onRefocus}
                />
              </View>
            )}
          </If>
          <If when={d().content.length === 0 && d().text !== ""}>
            {() => (
              <Text
                class="line-clamp-1 text-xs text-muted-foreground"
                style={d().color ? { color: d().color } : undefined}
              >
                {d().text}
              </Text>
            )}
          </If>
        </View>
      )}
    </If>
  );
}

export function SidebarToolbar(props: SidebarToolbarProps) {
  const { state } = props;
  // 部品が無くても、タイトルバーを隠しているときはドラッグ領域として出す
  const visible = () => state.config().visible || props.windowDrag();
  return (
    <If when={visible()}>
      {() => (
        <View
          testID="sidebar-toolbar"
          class="flex-row items-center gap-1 border-b border-sidebar-border px-1"
          style={{ height: SIDEBAR_TOOLBAR_HEIGHT, paddingLeft: 4 + props.controlsInset() }}
          desktop={{ windowDrag: props.windowDrag() }}
        >
          <Each of={SECTIONS}>
            {(section) => (
              <View
                class={
                  section() === "left"
                    ? "flex-1 flex-row items-center gap-0.5 overflow-hidden"
                    : "flex-row items-center justify-end gap-0.5"
                }
              >
                {/* keyは付けない。idで表示を使い回すと、設定を読み直して中身（runの有無・ビルトインかどうか等）が
                    変わっても、同じidの部品は前の設定のまま残る */}
                <Each of={state.config().sections[section()]}>
                  {(item) => <ToolbarItem {...props} item={item()} />}
                </Each>
              </View>
            )}
          </Each>
        </View>
      )}
    </If>
  );
}
