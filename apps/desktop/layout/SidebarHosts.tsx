// サイドバーの、繋いでいるホスト（自分のPCと接続先）のタブと、ワークスペース一覧の末尾の追加ボタン。
// タブを押すと一覧とメインの領域がそのホストのものに切り替わる。中身の状態はserver/hosts-state.tsが持つ

import { Text, View } from "nsh";
import { ContextMenu, Menu, MenuItem, MenuSeparator, Submenu } from "nsh/base";
import { Hint } from "../ui/hint";
import { ChevronRight, CircleQuestionMark, Icon, lucideIcon, Plus } from "../ui/icons";
import { spinClass } from "../ui/spin";

/** タブ1つ。状態はserver/hosts-state.tsの`HostStatus` */
export interface SidebarHostTab {
  id: string;
  name: string;
  status: "connecting" | "connected" | "waiting" | "closed";
  /** 自分のPCか */
  local: boolean;
}

/** 保存してあり、今は繋いでいない接続先 */
export interface SidebarSavedHost {
  id: string;
  name: string;
  address: string;
}

export interface SidebarHosts {
  tabs: () => SidebarHostTab[];
  displayedId: () => string;
  saved: () => SidebarSavedHost[];
  onSelect(hostId: string): void;
  /** アドレスを入れて新しい接続先へ繋ぐ（入力は呼ぶ側が聞く） */
  onConnectNew(): void;
  onConnectSaved(hostId: string): void;
  onRetry(hostId: string): void;
  onRename(hostId: string, current: string): void;
  onDisconnect(hostId: string): void;
  onRemove(hostId: string, name: string): void;
}

const MENU_CLASS = "min-w-40 max-w-80 rounded-md border border-border bg-popover p-1 shadow-md";
const MENU_ITEM_CLASS =
  "cursor-pointer flex-row items-center gap-1.5 rounded-sm px-2 py-1 hover:bg-accent focus:bg-accent";
const MENU_SEPARATOR_CLASS = "my-1 h-px bg-border";

const MONITOR = lucideIcon("monitor") ?? CircleQuestionMark;
const LOADER_CIRCLE = lucideIcon("loader-circle") ?? CircleQuestionMark;

function MenuText(props: { children: string }) {
  return <Text class="text-xs text-popover-foreground">{props.children}</Text>;
}

function SubmenuTrigger(props: { children: string }) {
  return (
    <View class={MENU_ITEM_CLASS}>
      <Text class="flex-1 text-xs text-popover-foreground">{props.children}</Text>
      <Icon icon={ChevronRight} color="muted-foreground" size={12} />
    </View>
  );
}

/** 「別の端末に接続」の項目（前に繋いだ端末と新しい接続先） */
function ConnectItems(props: { hosts: SidebarHosts }) {
  return (
    <>
      <If when={props.hosts.saved().length > 0}>
        {() => (
          <>
            <MenuItem class="px-2 py-1" disabled>
              <Text class="text-xs text-muted-foreground">前に繋いだ端末</Text>
            </MenuItem>
            <Each of={props.hosts.saved()} key={(h) => h.id}>
              {(host) => (
                <MenuItem
                  class={MENU_ITEM_CLASS}
                  onSelect={() => props.hosts.onConnectSaved(host().id)}
                >
                  <View class="flex-1">
                    <Text class="text-xs text-popover-foreground">{host().name}</Text>
                    <Text class="font-mono text-xs text-muted-foreground">{host().address}</Text>
                  </View>
                </MenuItem>
              )}
            </Each>
            <MenuSeparator class={MENU_SEPARATOR_CLASS} />
          </>
        )}
      </If>
      <MenuItem class={MENU_ITEM_CLASS} onSelect={() => props.hosts.onConnectNew()}>
        <MenuText>新しい接続先…</MenuText>
      </MenuItem>
    </>
  );
}

/** 接続の状態の印 */
function StatusMark(props: { status: SidebarHostTab["status"] }) {
  return props.status === "connected" ? (
    <View testID="sidebar-host-connected" class="size-1.5 rounded-full bg-success" />
  ) : (
    <View testID="sidebar-host-connecting" class={spinClass()}>
      <Icon
        icon={LOADER_CIRCLE}
        color={props.status === "waiting" ? "warning" : "info"}
        size={10}
      />
    </View>
  );
}

function HostTab(props: { hosts: SidebarHosts; tab: () => SidebarHostTab }) {
  const active = () => props.hosts.displayedId() === props.tab().id;
  const tab = (
    <View
      testID={active() ? "sidebar-host-tab-active" : "sidebar-host-tab"}
      accessibilityLabel={props.tab().name}
      class={
        active()
          ? "cursor-pointer min-w-0 flex-1 flex-row items-center justify-center gap-1 rounded-sm border border-primary bg-primary/20 px-1 py-0.5"
          : "cursor-pointer min-w-0 flex-1 flex-row items-center justify-center gap-1 rounded-sm border border-transparent px-1 py-0.5 hover:bg-sidebar-accent"
      }
      onPress={() => props.hosts.onSelect(props.tab().id)}
    >
      {props.tab().local ? (
        <Icon icon={MONITOR} color={active() ? "foreground" : "muted-foreground"} size={11} />
      ) : (
        // 状態が変わったら印を作り直す
        <Each of={[props.tab().status]}>{(status) => <StatusMark status={status()} />}</Each>
      )}
      <Text
        class={
          active()
            ? "line-clamp-1 text-xs text-sidebar-foreground"
            : "line-clamp-1 text-xs text-muted-foreground"
        }
        style={{ flexShrink: 1 }}
      >
        {props.tab().name}
      </Text>
    </View>
  );
  if (props.tab().local) return tab;
  return (
    <ContextMenu trigger={tab} popupClass={MENU_CLASS}>
      <MenuItem class={MENU_ITEM_CLASS} onSelect={() => props.hosts.onRetry(props.tab().id)}>
        <MenuText>接続し直す</MenuText>
      </MenuItem>
      <MenuItem
        class={MENU_ITEM_CLASS}
        onSelect={() => props.hosts.onRename(props.tab().id, props.tab().name)}
      >
        <MenuText>名前を変更</MenuText>
      </MenuItem>
      <MenuItem class={MENU_ITEM_CLASS} onSelect={() => props.hosts.onDisconnect(props.tab().id)}>
        <MenuText>切断</MenuText>
      </MenuItem>
      <MenuSeparator class={MENU_SEPARATOR_CLASS} />
      <MenuItem
        class={MENU_ITEM_CLASS}
        destructive
        onSelect={() => props.hosts.onRemove(props.tab().id, props.tab().name)}
      >
        <MenuText>接続先から削除</MenuText>
      </MenuItem>
    </ContextMenu>
  );
}

/** ホストのタブの並び。接続先が無いときは出さない */
export function HostTabs(props: { hosts: SidebarHosts; panelStyle: () => object }) {
  return (
    <If when={props.hosts.tabs().length > 1}>
      {() => (
        <View
          testID="sidebar-host-tabs"
          class="flex-row items-center gap-0.5 overflow-hidden border border-border bg-chrome p-0.5"
          style={props.panelStyle()}
        >
          <Each of={props.hosts.tabs()} key={(t) => t.id}>
            {(tab) => <HostTab hosts={props.hosts} tab={tab} />}
          </Each>
          <Menu
            popupClass={MENU_CLASS}
            trigger={
              <View
                testID="sidebar-host-connect"
                accessibilityLabel="別の端末に接続"
                class="cursor-pointer size-5 items-center justify-center rounded-sm hover:bg-sidebar-accent"
                tooltip={<Hint label="別の端末に接続" />}
              >
                <Icon icon={Plus} color="muted-foreground" size={12} />
              </View>
            }
          >
            <ConnectItems hosts={props.hosts} />
          </Menu>
        </View>
      )}
    </If>
  );
}

/** ワークスペース一覧の末尾の追加ボタン。ワークスペースを足すか、別の端末へ繋ぐ */
export function AddButton(props: {
  hosts: SidebarHosts | undefined;
  onNewWorkspace: () => void;
  panelStyle: () => object;
}) {
  return (
    <Menu
      popupClass={MENU_CLASS}
      trigger={
        <View
          testID="sidebar-add"
          accessibilityLabel="ワークスペースを追加・別の端末に接続"
          class="cursor-pointer h-7 items-center justify-center border border-dashed border-border hover:bg-sidebar-accent"
          style={props.panelStyle()}
        >
          <Icon icon={Plus} color="muted-foreground" size={14} />
        </View>
      }
    >
      <MenuItem class={MENU_ITEM_CLASS} onSelect={() => props.onNewWorkspace()}>
        <MenuText>ワークスペースを追加</MenuText>
      </MenuItem>
      <If when={props.hosts}>
        {(hosts) => (
          <Submenu trigger={<SubmenuTrigger>別の端末に接続</SubmenuTrigger>}>
            <ConnectItems hosts={hosts()} />
          </Submenu>
        )}
      </If>
    </Menu>
  );
}
