// ウィンドウ左のサイドバー。ワークスペースとBoardの一覧（ブランチ・エージェント状態・フェーズ・ベル）と、
// 設定のcustomViewsを切り替えて出す。並べる中身の組み立てはコアのbuildSidebarWorkspaceItems。

import { computed, Text, View } from "nsh";
import { ContextMenu, MenuItem } from "nsh/base";
import {
  agentStatusBadgeLabel,
  buildSidebarWorkspaceItems,
  type SidebarBoardItem,
  type SidebarBoardStatusLine,
  type SidebarWorkspaceItem,
} from "../../../src/core/sidebar-props";
import { BrowserTab } from "../browser/BrowserTab";
import type { AppConfig } from "../config/app-config";
import { Bell, Icon } from "../ui/icons";
import { SidebarToolbar, type SidebarToolbarProps } from "../ui/sidebar-toolbar";
import type { AppState } from "./app-state";

/** ワークスペース一覧のビューのid（customViewsのidとは重ならない。コアのWORKSPACES_VIEW_IDと同じ） */
export const WORKSPACES_VIEW_ID = "workspaces";

const MENU_CLASS = "min-w-40 rounded-md border border-border bg-popover p-1 shadow-md";
const MENU_ITEM_CLASS = "rounded-sm px-2 py-1 hover:bg-accent";

/** サイドバーから頼む、入力欄・確認が要る操作 */
export interface SidebarActions {
  renameBoard(boardId: string, current: string): void;
  renameWorkspace(workspaceId: string, current: string): void;
  closeBoard(boardId: string, label: string): void;
  closeWorkspace(workspaceId: string, label: string): void;
}

export interface SidebarProps {
  app: AppState;
  config: AppConfig;
  /** 出しているビュー（`workspaces`かcustomViewのid） */
  view: () => string;
  onSelectView: (viewId: string) => void;
  actions: SidebarActions;
  /** 上端のツールバー。省略時は出さない */
  toolbar?: SidebarToolbarProps;
}

function MenuText(props: { children: string }) {
  return <Text class="text-xs text-popover-foreground">{props.children}</Text>;
}

/** 設定（board.phases・sidebar.boardStatus）で利用者が決めた文字色。未指定はundefined */
function lineColor(line: SidebarBoardStatusLine): string | undefined {
  const color = line.kind === "phase" ? line.phase.color : line.color;
  return color ?? undefined;
}

function statusText(line: SidebarBoardStatusLine): string {
  if (line.kind === "phase") return line.phase.label;
  if (line.kind === "agent") {
    const label = agentStatusBadgeLabel(line.agent.status);
    const text = line.agent.statusText ?? label ?? "";
    return `${line.prefix ?? ""}${line.agent.agent}${text ? ` ${text}` : ""}`;
  }
  return `${line.prefix ?? ""}${line.value}`;
}

function BoardRow(
  props: SidebarProps & { workspace: () => SidebarWorkspaceItem; board: () => SidebarBoardItem },
) {
  const { app, workspace, board } = props;
  const row = (
    <View
      testID="sidebar-board"
      class={
        board().active
          ? "gap-0.5 rounded-md bg-sidebar-accent px-2 py-1"
          : "gap-0.5 rounded-md px-2 py-1 hover:bg-sidebar-accent"
      }
      onPress={() => {
        app.manager.switchWorkspace(workspace().workspaceId);
        app.manager.switchBoard(board().boardId);
      }}
    >
      <View class="flex-row items-center gap-1">
        <Text
          class={
            board().active
              ? "flex-1 text-xs text-sidebar-accent-foreground"
              : "flex-1 text-xs text-sidebar-foreground"
          }
        >
          {board().label}
        </Text>
        <If when={board().bell}>{() => <Icon icon={Bell} color="warning" size={12} />}</If>
      </View>
      <Each of={board().statusItems}>
        {(line) => (
          <Text
            class="text-xs text-muted-foreground"
            style={lineColor(line()) ? { color: lineColor(line()) } : undefined}
          >
            {statusText(line())}
          </Text>
        )}
      </Each>
    </View>
  );
  return (
    <ContextMenu trigger={row} popupClass={MENU_CLASS}>
      <MenuItem
        class={MENU_ITEM_CLASS}
        onSelect={() => props.actions.renameBoard(board().boardId, board().label)}
      >
        <MenuText>名前を変更</MenuText>
      </MenuItem>
      <MenuItem
        class={MENU_ITEM_CLASS}
        destructive
        onSelect={() => props.actions.closeBoard(board().boardId, board().label)}
      >
        <MenuText>Boardを削除</MenuText>
      </MenuItem>
    </ContextMenu>
  );
}

function WorkspaceSection(props: SidebarProps & { workspace: () => SidebarWorkspaceItem }) {
  const { app, workspace } = props;
  const header = (
    <View
      class="px-2 pt-2 pb-1"
      onPress={() => app.manager.switchWorkspace(workspace().workspaceId)}
    >
      <Text
        class={
          workspace().active
            ? "text-xs font-semibold text-sidebar-foreground"
            : "text-xs font-semibold text-muted-foreground"
        }
      >
        {workspace().label}
      </Text>
    </View>
  );
  return (
    <View class="gap-0.5">
      <ContextMenu trigger={header} popupClass={MENU_CLASS}>
        <MenuItem
          class={MENU_ITEM_CLASS}
          onSelect={() => app.manager.newBoard(workspace().workspaceId)}
        >
          <MenuText>Boardを追加</MenuText>
        </MenuItem>
        <MenuItem
          class={MENU_ITEM_CLASS}
          onSelect={() => props.actions.renameWorkspace(workspace().workspaceId, workspace().label)}
        >
          <MenuText>名前を変更</MenuText>
        </MenuItem>
        <MenuItem
          class={MENU_ITEM_CLASS}
          destructive
          onSelect={() => props.actions.closeWorkspace(workspace().workspaceId, workspace().label)}
        >
          <MenuText>ワークスペースを削除</MenuText>
        </MenuItem>
      </ContextMenu>
      <Each of={workspace().boards} key={(b) => b.boardId}>
        {(board) => <BoardRow {...props} workspace={workspace} board={board} />}
      </Each>
      <If when={workspace().popup}>
        {(popup) => (
          <View
            class="rounded-md px-2 py-1 hover:bg-sidebar-accent"
            onPress={() => {
              app.manager.switchWorkspace(workspace().workspaceId);
              if (!popup().visible) app.manager.togglePopupVisibility();
            }}
          >
            <Text class="text-xs text-muted-foreground">{popup().label}</Text>
          </View>
        )}
      </If>
    </View>
  );
}

export function Sidebar(props: SidebarProps) {
  const { app, config } = props;
  // 一覧はタブ変数の変化でも組み直す（ブランチ・エージェント状態）
  const workspaces = computed(
    () => {
      const v = app.view();
      const resolved = config.resolved();
      return buildSidebarWorkspaceItems(
        v.workspaces,
        v.activeWorkspaceId,
        resolved.board.phases,
        resolved.sidebar.boardStatus,
      );
    },
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  const views = () => [
    { id: WORKSPACES_VIEW_ID, name: "Workspaces" },
    ...config.resolved().customViews.map((v) => ({ id: v.id, name: v.name })),
  ];
  const customView = () => config.resolved().customViews.find((v) => v.id === props.view());
  return (
    <View class="w-52 border-r border-sidebar-border bg-sidebar">
      <If when={props.toolbar}>{(toolbar) => <SidebarToolbar {...toolbar()} />}</If>
      <If when={views().length > 1}>
        {() => (
          <View class="h-6 flex-row items-stretch border-b border-sidebar-border">
            <Each of={views()} key={(v) => v.id}>
              {(v) => (
                <View
                  class={
                    v().id === props.view()
                      ? "justify-center border-b-2 border-primary px-2"
                      : "justify-center px-2"
                  }
                  onPress={() => props.onSelectView(v().id)}
                >
                  <Text class="text-xs text-sidebar-foreground">{v().name}</Text>
                </View>
              )}
            </Each>
          </View>
        )}
      </If>
      <View class="flex-1">
        <Each of={[customView()?.id ?? WORKSPACES_VIEW_ID]}>
          {(id) =>
            id() === WORKSPACES_VIEW_ID ? (
              <View class="flex-1 gap-1 p-1">
                <Each of={workspaces()} key={(w) => w.workspaceId}>
                  {(workspace) => <WorkspaceSection {...props} workspace={workspace} />}
                </Each>
              </View>
            ) : (
              <BrowserTab
                app={app}
                config={config}
                tabId={`sidebar-${id()}`}
                url={customView()?.url ?? "about:blank"}
                visible
              />
            )
          }
        </Each>
      </View>
    </View>
  );
}
