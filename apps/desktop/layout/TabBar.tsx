// タイルのタブバー。タブの切り替え・閉じる・右クリックメニュー（名前の変更・ズーム）と、
// 新しいタブ（シェルの選択）、右端にタイルの分割・ズームを置く。

import { AnimatedValue, type Point, signal, Text, View } from "nsh";
import { ContextMenu, Menu, MenuItem } from "nsh/base";
import type { KeybindAction, ShellProfile } from "@niwaterm/config";
import { resolveShellProfileCommand } from "../../../packages/core/shell-profiles";
import { describeTab, tabSharePrompt } from "../../../packages/core/tab-info";
import type { TabId, TileLeaf } from "../../../packages/core/tile-layout";
import { copyToClipboard } from "../terminal/clipboard";
import { Hint, ICON_BUTTON_CLASS } from "../ui/hint";
import { HintLabel } from "../ui/hint-mode";
import {
  Bell,
  ChevronDown,
  CircleQuestionMark,
  Icon,
  type IconPaths,
  lucideIcon,
  Plus,
  X,
} from "../ui/icons";
import type { AppState, LayoutView } from "./app-state";

export interface TabBarProps {
  app: AppState;
  tile: TileLeaf;
  shellProfiles: () => ShellProfile[];
  /** ブラウザタブで最初に開くURL。省略時はブラウザタブを選べない */
  browserUrl?: () => string;
  /** 新しいタブを開くキー（`Ctrl+B C`）。ツールチップに添える */
  newTabShortcut?: () => string | undefined;
  /** 新しいブラウザタブを開くキー。タブの種類メニューの「ブラウザ」に添える */
  newBrowserTabShortcut?: () => string | undefined;
  /** 右端のボタン（分割・ズーム）のツールチップに添えるキー */
  shortcutFor?: (action: KeybindAction) => string | undefined;
  /** タブの名前を変える入力欄を開く */
  onRename(tabId: TabId, current: string): void;
  /**
   * ターミナルの上へ重ねて出すか。重ねるときは後ろの文字が透けないよう不透明な地で塗る
   * （`chrome`は`backgroundOpacity`で半透明になり、背景画像があると透明になる）
   */
  overlay?: boolean;
  /** メニューを閉じた後などに、フォーカス中のタイルの端末へ入力を戻す */
  onRefocus(): void;
  /**
   * タブをドラッグし始めた。`origin`は押した位置（画面の座標）、`dx`・`dy`はpanで動かしている移動量。
   * 省略時はタブをドラッグできない
   */
  onTabDragStart?(tabId: TabId, origin: Point, dx: AnimatedValue, dy: AnimatedValue): void;
  /** タブを離した。`translation`は押した位置からの移動量で、取り消したときはnull */
  onTabDragEnd?(tabId: TabId, translation: Point | null): void;
}

const TERMINAL = lucideIcon("terminal") ?? CircleQuestionMark;
const GLOBE = lucideIcon("globe") ?? CircleQuestionMark;
const COLUMNS_2 = lucideIcon("columns-2") ?? CircleQuestionMark;
const ROWS_2 = lucideIcon("rows-2") ?? CircleQuestionMark;
const MAXIMIZE_2 = lucideIcon("maximize-2") ?? CircleQuestionMark;
const MINIMIZE_2 = lucideIcon("minimize-2") ?? CircleQuestionMark;

/**
 * タブで動いているエージェントの、点で知らせる状態。待機中（idle）は知らせることが無いので出さない。
 * タブ変数はサイドバー用の一覧にしか載っていないので、アクティブなBoardのものを引く
 */
export function tabAgentDot(view: LayoutView, tabId: TabId): "working" | "blocked" | null {
  const workspace = view.workspaces.find((w) => w.workspaceId === view.activeWorkspaceId);
  const board = workspace?.boards.find((b) => b.boardId === workspace.activeBoardId);
  const vars = board?.tabVars[tabId];
  if (!vars?.["agent"]) return null;
  const status = vars["agent_status"];
  return status === "working" || status === "blocked" ? status : null;
}

/** タブ名の左の目印。エージェントが動いている間は状態色の点、それ以外は種類（端末・ブラウザ）のアイコン */
function TabGlyph(props: { app: AppState; tabId: TabId; active: boolean }) {
  const view = props.app.view;
  const dot = () => tabAgentDot(view(), props.tabId);
  const icon = (): IconPaths => (view().browserUrls[props.tabId] !== undefined ? GLOBE : TERMINAL);
  return (
    <View testID="tab-glyph" class="size-3 items-center justify-center">
      <If when={dot()}>
        {(status) => (
          <View
            testID={`tab-agent-${status()}`}
            class={`size-1.5 rounded-full ${status() === "blocked" ? "bg-warning" : "bg-info"}`}
          />
        )}
      </If>
      <If when={dot() === null}>
        {() => (
          <Icon icon={icon()} color={props.active ? "foreground" : "muted-foreground"} size={12} />
        )}
      </If>
    </View>
  );
}

const MENU_CLASS = "min-w-40 rounded-md border border-border bg-popover p-1 shadow-md";
const MENU_ITEM_CLASS = "cursor-pointer rounded-sm px-2 py-1 hover:bg-accent";
const MENU_ROW_CLASS =
  "cursor-pointer flex-row items-center gap-4 rounded-sm px-2 py-1 hover:bg-accent focus:bg-accent";

function TabItem(props: TabBarProps & { tabId: TabId }) {
  const { app, tile, tabId } = props;
  const view = app.view;
  const active = () => tabId === tile.activeTabId;
  const name = () => view().tabNames[tabId] ?? tabId;
  const zoomed = () => view().zoomedTileId === tile.id;
  const autoZoom = () => view().autoZoomTabIds.includes(tabId);
  const dx = new AnimatedValue(0);
  const dy = new AnimatedValue(0);
  const dragging = signal(false);
  const trigger = (
    <View
      testID="tab-item"
      pan={props.onTabDragStart ? { x: dx, y: dy } : undefined}
      style={{
        transform: [{ translateX: dx }, { translateY: dy }],
        zIndex: dragging() ? 10 : 0,
        opacity: dragging() ? 0.8 : 1,
      }}
      onPanStart={(e) => {
        dragging.set(true);
        props.onTabDragStart?.(tabId, e.origin, dx, dy);
      }}
      onPanEnd={(e) => {
        dragging.set(false);
        dx.set(0);
        dy.set(0);
        props.onTabDragEnd?.(tabId, e.cancelled ? null : e.translation);
      }}
      class={
        // 前面のタブはタイルのフォーカスに関係なく塗る（フォーカス中のタイルはタイルの枠の色で分かる）
        active()
          ? "cursor-pointer h-6 flex-row items-center gap-1.5 rounded-sm bg-accent pl-2 pr-1"
          : "cursor-pointer h-6 flex-row items-center gap-1.5 rounded-sm pl-2 pr-1 hover:bg-accent/60"
      }
      onPress={() => {
        app.manager.switchTab(tile.id, tabId);
        if (app.manager.getFocusedTileId() !== tile.id) app.manager.focusTile(tile.id);
      }}
    >
      <TabGlyph app={app} tabId={tabId} active={active()} />
      <If when={view().bellTabIds.includes(tabId)}>
        {() => <Icon icon={Bell} color="warning" size={12} />}
      </If>
      <Text class={active() ? "text-xs text-accent-foreground" : "text-xs text-muted-foreground"}>
        {name()}
      </Text>
      <View
        class={ICON_BUTTON_CLASS}
        accessibilityLabel="タブを閉じる"
        onPress={() => app.manager.closeTab(tile.id, tabId)}
      >
        <Icon icon={X} color="muted-foreground" size={12} />
      </View>
      <HintLabel id={`tab:${tabId}`} />
    </View>
  );
  return (
    <ContextMenu trigger={trigger} popupClass={MENU_CLASS} onClose={() => props.onRefocus()}>
      <MenuItem class={MENU_ITEM_CLASS} onSelect={() => props.onRename(tabId, name())}>
        <Text class="text-xs text-popover-foreground">名前を変更</Text>
      </MenuItem>
      <MenuItem class={MENU_ITEM_CLASS} onSelect={() => app.manager.toggleZoomTile(tile.id)}>
        <Text class="text-xs text-popover-foreground">
          {zoomed() ? "ズームを解除" : "ズーム表示"}
        </Text>
      </MenuItem>
      <MenuItem
        class={MENU_ITEM_CLASS}
        checked={autoZoom()}
        onSelect={() => app.manager.setTabAutoZoom(tabId, !autoZoom())}
      >
        <Text class="text-xs text-popover-foreground">フォーカス時にズーム</Text>
      </MenuItem>
      <MenuItem
        class={MENU_ITEM_CLASS}
        onSelect={() => {
          const info = describeTab(view().workspaces, tabId);
          if (info) copyToClipboard(tabSharePrompt(info));
        }}
      >
        <Text class="text-xs text-popover-foreground">AIに共有するコマンドをコピー</Text>
      </MenuItem>
    </ContextMenu>
  );
}

/** タブバー右端のボタン */
function BarButton(props: {
  testID: string;
  label: string;
  icon: IconPaths;
  shortcut?: string | undefined;
  onPress: () => void;
}) {
  return (
    <View
      testID={props.testID}
      class={`${ICON_BUTTON_CLASS} self-center`}
      accessibilityLabel={props.label}
      tooltip={<Hint label={props.label} shortcut={props.shortcut} />}
      onPress={props.onPress}
    >
      <Icon icon={props.icon} color="muted-foreground" size={12} />
    </View>
  );
}

export function TabBar(props: TabBarProps) {
  const { app, tile } = props;
  const zoomed = () => app.view().zoomedTileId === tile.id;
  const split = (orientation: "vertical" | "horizontal") => {
    app.manager.splitTile(tile.id, orientation);
    props.onRefocus();
  };
  const newTab = (shellProfileId?: string) => {
    const resolved = resolveShellProfileCommand(props.shellProfiles(), shellProfileId);
    if (!resolved.ok) {
      console.error(`[layout] ${resolved.error}`);
      return;
    }
    app.manager.newTab(tile.id, resolved.command);
    props.onRefocus();
  };
  return (
    <View
      class={`flex-row h-8 items-center gap-0.5 px-1 ${props.overlay ? "bg-popover" : "bg-chrome"}`}
    >
      <Each of={tile.tabIds}>{(tabId) => <TabItem {...props} tabId={tabId()} />}</Each>
      <View
        class={`${ICON_BUTTON_CLASS} self-center ml-1`}
        accessibilityLabel="新しいタブ"
        tooltip={<Hint label="新しいタブ" shortcut={props.newTabShortcut?.()} />}
        onPress={() => newTab()}
      >
        <Icon icon={Plus} color="muted-foreground" />
      </View>
      <Menu
        popupClass={MENU_CLASS}
        onClose={() => props.onRefocus()}
        trigger={
          <View
            class={`${ICON_BUTTON_CLASS} self-center`}
            accessibilityLabel="タブの種類を選択"
            tooltip={<Hint label="タブの種類を選択" />}
          >
            <Icon icon={ChevronDown} color="muted-foreground" />
          </View>
        }
      >
        <MenuItem class={MENU_ROW_CLASS} onSelect={() => newTab()}>
          <Text class="text-xs text-popover-foreground">デフォルト</Text>
        </MenuItem>
        <Each of={props.shellProfiles()} key={(p) => p.id}>
          {(profile) => (
            <MenuItem class={MENU_ROW_CLASS} onSelect={() => newTab(profile().id)}>
              <Text class="text-xs text-popover-foreground">{profile().name}</Text>
            </MenuItem>
          )}
        </Each>
        <If when={props.browserUrl !== undefined}>
          {() => (
            <MenuItem
              class={MENU_ROW_CLASS}
              onSelect={() => {
                if (props.browserUrl) app.manager.newBrowserTab(tile.id, props.browserUrl());
              }}
            >
              <Text class="flex-1 text-xs text-popover-foreground">ブラウザ</Text>
              <If when={props.newBrowserTabShortcut?.()}>
                {(shortcut) => <Text class="text-xs text-muted-foreground">{shortcut()}</Text>}
              </If>
            </MenuItem>
          )}
        </If>
      </Menu>
      <View class="flex-1" />
      <BarButton
        testID="tab-bar-split-vertical"
        label="左右に分割"
        icon={COLUMNS_2}
        shortcut={props.shortcutFor?.("split-vertical")}
        onPress={() => split("vertical")}
      />
      <BarButton
        testID="tab-bar-split-horizontal"
        label="上下に分割"
        icon={ROWS_2}
        shortcut={props.shortcutFor?.("split-horizontal")}
        onPress={() => split("horizontal")}
      />
      <BarButton
        testID="tab-bar-zoom"
        label={zoomed() ? "ズームを解除" : "ズーム表示"}
        icon={zoomed() ? MINIMIZE_2 : MAXIMIZE_2}
        shortcut={props.shortcutFor?.("toggle-zoom")}
        onPress={() => {
          app.manager.toggleZoomTile(tile.id);
          props.onRefocus();
        }}
      />
    </View>
  );
}
