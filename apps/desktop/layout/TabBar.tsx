// タイルのタブバー。タブの切り替え・閉じる・右クリックメニュー（名前の変更・ズーム）と、
// 新しいタブ（シェルの選択）を置く。

import { Text, View } from "nsh";
import { ContextMenu, MenuButton, MenuItem, Tooltip } from "nsh/base";
import type { ShellProfile } from "@niwaterm/config";
import { resolveShellProfileCommand } from "../../../src/core/shell-profiles";
import type { TabId, TileLeaf } from "../../../src/core/tile-layout";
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
  /** タブの名前を変える入力欄を開く */
  onRename(tabId: TabId, current: string): void;
  /** メニューを閉じた後などに、フォーカス中のタイルの端末へ入力を戻す */
  onRefocus(): void;
}

const MENU_CLASS = "min-w-40 rounded-md border border-border bg-popover p-1 shadow-md";
const MENU_ITEM_CLASS = "rounded-sm px-2 py-1 hover:bg-accent";
const TOOLTIP_CLASS =
  "flex-row items-center gap-2 rounded-md border border-border bg-popover px-2 py-1 shadow-md";
const ICON_BUTTON_CLASS = "size-5 items-center justify-center rounded-sm hover:bg-accent";

function Hint(props: { label: string; shortcut?: string }) {
  return (
    <Tooltip class={TOOLTIP_CLASS} placement="bottom">
      <Text class="text-xs text-popover-foreground">{props.label}</Text>
      <If when={props.shortcut !== undefined}>
        {() => <Text class="text-xs text-muted-foreground">{props.shortcut}</Text>}
      </If>
    </Tooltip>
  );
}

/** シェルの選択メニューの「既定のシェル」の項目 */
const DEFAULT_SHELL_ID = "";
/** シェルの選択メニューの「ブラウザ」の項目。シェルプロファイルのidと重ならない */
const BROWSER_ID = " browser";

function TabItem(props: TabBarProps & { tabId: TabId }) {
  const { app, tile, tabId } = props;
  const view = app.view;
  const active = () => tabId === tile.activeTabId;
  const name = () => view().tabNames[tabId] ?? tabId;
  const zoomed = () => view().zoomedTileId === tile.id;
  const autoZoom = () => view().autoZoomTabIds.includes(tabId);
  const trigger = (
    <View
      class={
        active()
          ? "flex-row items-center gap-1 pl-3 pr-1 bg-background border-t-2 border-primary"
          : "flex-row items-center gap-1 pl-3 pr-1"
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
      <MenuButton
        class={`${ICON_BUTTON_CLASS} self-center`}
        accessibilityLabel="タブの種類を選択"
        tooltip={<Hint label="タブの種類を選択" />}
        items={[
          { id: DEFAULT_SHELL_ID, label: "デフォルト" },
          ...props.shellProfiles().map((p) => ({ id: p.id, label: p.name })),
          ...(props.browserUrl ? [{ id: BROWSER_ID, label: "ブラウザ" }] : []),
        ]}
        onSelect={(e) => {
          if (e.id === BROWSER_ID) {
            if (props.browserUrl) app.manager.newBrowserTab(tile.id, props.browserUrl());
            return;
          }
          newTab(e.id === DEFAULT_SHELL_ID ? undefined : e.id);
        }}
      >
        <Icon icon={ChevronDown} color="muted-foreground" />
      </MenuButton>
    </View>
  );
}
