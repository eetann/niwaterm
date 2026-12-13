// タイルのタブバー。タブの切り替え・閉じる・右クリックメニュー（名前の変更・ズーム）と、
// 新しいタブ（シェルの選択）を置く。

import { AnimatedValue, type Point, signal, Text, View } from "nsh";
import { ContextMenu, Menu, MenuItem } from "nsh/base";
import type { ShellProfile } from "@niwaterm/config";
import { resolveShellProfileCommand } from "../../../src/core/shell-profiles";
import type { TabId, TileLeaf } from "../../../src/core/tile-layout";
import { Hint, ICON_BUTTON_CLASS } from "../ui/hint";
import { HintLabel } from "../ui/hint-mode";
import { Bell, ChevronDown, Icon, Plus, X } from "../ui/icons";
import type { AppState } from "./app-state";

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
  /** タブの名前を変える入力欄を開く */
  onRename(tabId: TabId, current: string): void;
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
        active()
          ? "cursor-pointer flex-row items-center gap-1 pl-3 pr-1 bg-background border-t-2 border-primary"
          : "cursor-pointer flex-row items-center gap-1 pl-3 pr-1"
      }
      onPress={() => {
        app.manager.switchTab(tile.id, tabId);
        if (app.manager.getFocusedTileId() !== tile.id) app.manager.focusTile(tile.id);
      }}
    >
      <If when={view().bellTabIds.includes(tabId)}>
        {() => <Icon icon={Bell} color="warning" size={12} />}
      </If>
      <Text class={active() ? "text-xs text-foreground" : "text-xs text-muted-foreground"}>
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
    </ContextMenu>
  );
}

export function TabBar(props: TabBarProps) {
  const { app, tile } = props;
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
    <View class="flex-row h-6 items-stretch bg-muted">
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
    </View>
  );
}
