// ウィンドウ左のサイドバー。ワークスペースとBoardの一覧（ブランチ・エージェント状態・フェーズ・ベル）と、
// 設定のcustomViewsを切り替えて出す。並べる中身の組み立てはコアのbuildSidebarWorkspaceItems。

import {
  AnimatedValue,
  computed,
  Scroll,
  type ScrollRef,
  signal,
  Text,
  untracked,
  View,
  type WheelEvent,
} from "nsh";
import { ContextMenu, MenuItem, MenuSeparator, Submenu } from "nsh/base";
import type { JSX } from "nsh/jsx-runtime";
import { type LayoutListEntry, listResolvedLayouts } from "../../../src/core/layout-presets";
import {
  agentStatusBadgeLabel,
  buildSidebarWorkspaceItems,
  type SidebarBoardItem,
  type SidebarBoardStatusLine,
  type SidebarWorkspaceItem,
} from "../../../src/core/sidebar-props";
import { type BrowserKeySink, BrowserTab } from "../browser/BrowserTab";
import type { AppConfig } from "../config/app-config";
import { createLayoutSource } from "../config/project-config";
import { HintLabel } from "../ui/hint-mode";
import { Bell, Check, ChevronRight, Icon } from "../ui/icons";
import { SidebarToolbar, type SidebarToolbarProps } from "../ui/sidebar-toolbar";
import type { AppState } from "./app-state";
import { createSidebarDrop, type SidebarDrop, type SidebarDropWorkspace } from "./sidebar-drop";

/** ワークスペース一覧のビューのid（customViewsのidとは重ならない。コアのWORKSPACES_VIEW_IDと同じ） */
export const WORKSPACES_VIEW_ID = "workspaces";

const MENU_CLASS = "min-w-40 max-w-80 rounded-md border border-border bg-popover p-1 shadow-md";
const MENU_ITEM_CLASS =
  "flex-row items-center gap-1.5 rounded-sm px-2 py-1 hover:bg-accent focus:bg-accent";
const MENU_SEPARATOR_CLASS = "my-1 h-px bg-border";

/** サイドバーから頼む、入力欄・確認が要る操作 */
export interface SidebarActions {
  renameBoard(boardId: string, current: string): void;
  renameWorkspace(workspaceId: string, current: string): void;
  closeBoard(boardId: string, label: string): void;
  closeWorkspace(workspaceId: string, label: string): void;
  setBoardWorktree(boardId: string): void;
  /** 紐づくワークツリーを消す（確認と実行は呼ぶ側が行う） */
  removeBoardWorktree(boardId: string, worktreePath: string): void;
  /** 選んだプリセットを今すぐ適用し、起動時レイアウトにも紐づける（確認は呼ぶ側が取る） */
  applyBoardLayout(boardId: string, label: string, entry: LayoutListEntry): void;
}

export interface SidebarProps {
  app: AppState;
  /** カスタムビューのページで押されたprefixと2打目の受け口 */
  browserKeys?: BrowserKeySink | undefined;
  config: AppConfig;
  /** 出しているビュー（`workspaces`かcustomViewのid） */
  view: () => string;
  onSelectView: (viewId: string) => void;
  actions: SidebarActions;
  /** 上端のツールバー。省略時は出さない */
  toolbar?: SidebarToolbarProps;
  /** 幅。省略時はDEFAULT_SIDEBAR_WIDTH */
  width?: () => number;
  /** 右端の境目をドラッグして幅を変えた。省略時は境目を出さない */
  onResize?: (width: number) => void;
}

export const DEFAULT_SIDEBAR_WIDTH = 208;

/** マウスのホイール1目盛りで、ビュー切り替えのタブを横へ送る量(pt) */
const WHEEL_LINE_PX = 24;

function MenuText(props: { children: string }) {
  return <Text class="text-xs text-popover-foreground">{props.children}</Text>;
}

/** 選べない説明の行 */
function MenuNote(props: { children: string }) {
  return (
    <MenuItem class="px-2 py-1" disabled>
      <Text class="text-xs text-muted-foreground">{props.children}</Text>
    </MenuItem>
  );
}

/** チェックの付く項目。チェックの無い行も同じ幅だけ空けて、ラベルの頭を揃える */
function CheckItem(props: { checked: boolean; onSelect: () => void; children: JSX.Element }) {
  return (
    <MenuItem class={MENU_ITEM_CLASS} checked={props.checked} onSelect={props.onSelect}>
      <View class="size-3">
        <If when={props.checked}>{() => <Icon icon={Check} size={12} />}</If>
      </View>
      {props.children}
    </MenuItem>
  );
}

function SubmenuTrigger(props: { children: string }) {
  return (
    <View class={MENU_ITEM_CLASS}>
      <Text class="flex-1 text-xs text-popover-foreground">{props.children}</Text>
      <Icon icon={ChevronRight} color="muted-foreground" size={12} />
    </View>
  );
}

const RESUME_CHOICES: { value: boolean | null; label: string }[] = [
  { value: null, label: "設定に従う" },
  { value: true, label: "再実行する" },
  { value: false, label: "再実行しない" },
];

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

type SectionProps = SidebarProps & {
  workspace: () => SidebarWorkspaceItem;
  drop: SidebarDrop;
  /** 並び替えの計算に使う、今のワークスペースとBoardの並び */
  order: () => readonly SidebarDropWorkspace[];
};

function BoardRow(props: SectionProps & { board: () => SidebarBoardItem }) {
  const { app, workspace, board } = props;
  const drag = new AnimatedValue(0);
  const dragging = signal(false);
  const row = (
    <View
      testID="sidebar-board"
      pan={{ y: drag }}
      onPanStart={() => dragging.set(true)}
      onPanEnd={(e) => {
        dragging.set(false);
        drag.set(0);
        if (e.cancelled) return;
        const boardId = board().boardId;
        const target = props.drop.boardTarget(
          props.order(),
          workspace().workspaceId,
          boardId,
          e.translation.y,
        );
        if (!target) return;
        if (target.workspaceId === workspace().workspaceId) {
          app.manager.moveBoard(boardId, target.index);
        } else {
          app.manager.moveBoardToWorkspace(boardId, target.workspaceId, target.index);
        }
      }}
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
      <HintLabel id={`board:${board().boardId}`} />
    </View>
  );
  const phases = () => props.config.resolved().board.phases;
  // 候補に無い文字列（CLIで直接付けたもの）が付いていても、今の状態が読み取れるよう末尾に足す
  const customPhase = () => {
    const current = board().phase;
    return current !== null && !phases().some((p) => p.id === current.value) ? current : null;
  };
  // プロジェクトローカルのプリセットはBoardのフォーカス中タブのcwdから引くので、開くたびに読む
  const layouts = signal<LayoutListEntry[] | null>(null);
  // 削除はアクティブなワークスペースのポップアップで走らせるので、ポップアップが開いていると実行できない。
  // ディレクトリが消えているワークツリーは`git worktree prune`の領分なので出さない
  const popupBusy = () => Boolean(app.view().popup);
  const loadLayouts = () => {
    layouts.set(null);
    const boardId = board().boardId;
    listResolvedLayouts(
      app.manager.getBoardFocusedCwd(boardId),
      createLayoutSource(props.config.resolved().layouts),
    ).then(
      (entries) => layouts.set(entries),
      (err: unknown) => {
        console.error(`[sidebar] レイアウトの一覧を読めませんでした: ${String(err)}`);
        layouts.set([]);
      },
    );
  };
  return (
    <View
      class={dragging() ? "rounded-md bg-sidebar-accent/60" : ""}
      style={{ transform: [{ translateY: drag }], zIndex: dragging() ? 1 : 0 }}
      onLayout={(e) =>
        props.drop.setBoardSpan(board().boardId, {
          top: e.bounds.origin.y,
          height: e.bounds.size.height,
        })
      }
    >
      <ContextMenu trigger={row} popupClass={MENU_CLASS}>
        <MenuItem
          class={MENU_ITEM_CLASS}
          onSelect={() => props.actions.renameBoard(board().boardId, board().label)}
        >
          <MenuText>名前を変更</MenuText>
        </MenuItem>
        <MenuItem
          class={MENU_ITEM_CLASS}
          onSelect={() => props.actions.setBoardWorktree(board().boardId)}
        >
          <MenuText>ワークツリーを設定</MenuText>
        </MenuItem>
        <If when={board().worktreeMissing ? null : board().worktreePath}>
          {(path) => (
            <MenuItem
              class={MENU_ITEM_CLASS}
              destructive
              disabled={popupBusy()}
              onSelect={() => props.actions.removeBoardWorktree(board().boardId, path())}
            >
              <MenuText>
                {popupBusy()
                  ? "ワークツリーを削除（ポップアップを閉じてから）"
                  : "ワークツリーを削除"}
              </MenuText>
            </MenuItem>
          )}
        </If>
        <Submenu trigger={<SubmenuTrigger>フェーズ</SubmenuTrigger>}>
          <If when={phases().length === 0 && customPhase() === null}>
            {() => <MenuNote>設定のboard.phasesで候補を定義できます</MenuNote>}
          </If>
          <Each of={phases()} key={(p) => p.id}>
            {(phase) => (
              <CheckItem
                checked={board().phase?.value === phase().id}
                onSelect={() => app.manager.setBoardPhase(board().boardId, phase().id)}
              >
                <View
                  class="size-2 rounded-full bg-accent"
                  style={
                    phase().color ? { backgroundColor: phase().color ?? undefined } : undefined
                  }
                />
                <MenuText>{phase().label}</MenuText>
              </CheckItem>
            )}
          </Each>
          <If when={customPhase()}>
            {(current) => (
              <CheckItem
                checked
                onSelect={() => app.manager.setBoardPhase(board().boardId, current().value)}
              >
                <MenuText>{current().label}</MenuText>
              </CheckItem>
            )}
          </If>
          <If when={board().phase !== null}>
            {() => (
              <>
                <MenuSeparator class={MENU_SEPARATOR_CLASS} />
                <MenuItem
                  class={MENU_ITEM_CLASS}
                  onSelect={() => app.manager.setBoardPhase(board().boardId, null)}
                >
                  <MenuText>フェーズを解除</MenuText>
                </MenuItem>
              </>
            )}
          </If>
        </Submenu>
        <Submenu
          trigger={<SubmenuTrigger>起動時レイアウト</SubmenuTrigger>}
          onOpenChange={(e) => {
            if (e.open) loadLayouts();
          }}
        >
          <MenuNote>選ぶと今すぐ適用し、次回の起動時も同じ構成にする</MenuNote>
          <If when={layouts() === null}>{() => <MenuNote>読み込み中</MenuNote>}</If>
          <If when={layouts()?.length === 0}>
            {() => <MenuNote>プリセットがありません</MenuNote>}
          </If>
          <Each of={layouts() ?? []} key={(e) => `${e.projectRoot ?? ""}\u0000${e.name}`}>
            {(entry) => (
              <CheckItem
                checked={board().startup?.preset === entry().name}
                onSelect={() =>
                  props.actions.applyBoardLayout(board().boardId, board().label, entry())
                }
              >
                <View class="flex-1">
                  <View class="flex-row items-center gap-2">
                    <Text class="flex-1 text-xs text-popover-foreground">{entry().name}</Text>
                    <If when={entry().projectRoot !== null}>
                      {() => <Text class="text-xs text-muted-foreground">project</Text>}
                    </If>
                  </View>
                  <If when={entry().description}>
                    {(description) => (
                      <Text class="text-xs text-muted-foreground">{description()}</Text>
                    )}
                  </If>
                  <If when={entry().projectRoot}>
                    {(root) => (
                      <Text class="text-xs text-muted-foreground">{`${root()}/.niwaterm/config.ts`}</Text>
                    )}
                  </If>
                </View>
              </CheckItem>
            )}
          </Each>
          <If when={board().startup !== null}>
            {() => (
              <>
                <MenuSeparator class={MENU_SEPARATOR_CLASS} />
                <MenuItem
                  class={MENU_ITEM_CLASS}
                  onSelect={() => app.manager.setBoardStartup(board().boardId, null)}
                >
                  <MenuText>紐づけを解除</MenuText>
                </MenuItem>
              </>
            )}
          </If>
        </Submenu>
        <Submenu trigger={<SubmenuTrigger>起動時にコマンドを再実行</SubmenuTrigger>}>
          <Each of={RESUME_CHOICES}>
            {(choice) => (
              <CheckItem
                checked={board().resume === choice().value}
                onSelect={() => app.manager.setBoardResume(board().boardId, choice().value)}
              >
                <MenuText>{choice().label}</MenuText>
              </CheckItem>
            )}
          </Each>
        </Submenu>
        <MenuSeparator class={MENU_SEPARATOR_CLASS} />
        <MenuItem
          class={MENU_ITEM_CLASS}
          destructive
          onSelect={() => props.actions.closeBoard(board().boardId, board().label)}
        >
          <MenuText>Boardを削除</MenuText>
        </MenuItem>
      </ContextMenu>
    </View>
  );
}

function WorkspaceSection(props: SectionProps) {
  const { app, workspace } = props;
  const drag = new AnimatedValue(0);
  const dragging = signal(false);
  const header = (
    <View
      testID="sidebar-workspace"
      class="px-2 pt-2 pb-1"
      pan={{ y: drag }}
      onPanStart={() => dragging.set(true)}
      onPanEnd={(e) => {
        dragging.set(false);
        drag.set(0);
        if (e.cancelled) return;
        const ids = props.order().map((w) => w.workspaceId);
        const index = props.drop.workspaceIndex(ids, workspace().workspaceId, e.translation.y);
        if (index !== null) app.manager.moveWorkspace(workspace().workspaceId, index);
      }}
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
      <HintLabel id={`workspace:${workspace().workspaceId}`} />
    </View>
  );
  return (
    <View
      class={dragging() ? "gap-0.5 rounded-md bg-sidebar-accent/60" : "gap-0.5"}
      style={{ transform: [{ translateY: drag }], zIndex: dragging() ? 1 : 0 }}
      onLayout={(e) =>
        props.drop.setWorkspaceSpan(workspace().workspaceId, {
          top: e.bounds.origin.y,
          height: e.bounds.size.height,
        })
      }
    >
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
        {(board) => <BoardRow {...props} board={board} />}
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
            <HintLabel id={`popup:${workspace().workspaceId}`} />
          </View>
        )}
      </If>
    </View>
  );
}

/**
 * サイドバーの右端の境目。nshではドラッグ中にレイアウトの幅を動かせないので、ドラッグ中は線だけを
 * 追従させ、離したときに幅を決める
 */
function SidebarResizer(props: SidebarProps & { onResize: (width: number) => void }) {
  const drag = new AnimatedValue(0);
  const dragging = signal(false);
  return (
    <View
      testID="sidebar-resizer"
      class="absolute inset-y-0 right-0 w-2 items-end"
      style={{ cursor: "col-resize", transform: [{ translateX: drag }] }}
      pan={{ x: drag }}
      onPanStart={() => dragging.set(true)}
      onPanEnd={(e) => {
        dragging.set(false);
        drag.set(0);
        if (e.cancelled) return;
        props.onResize((props.width?.() ?? DEFAULT_SIDEBAR_WIDTH) + e.translation.x);
      }}
    >
      <View class={dragging() ? "h-full w-0.5 bg-primary" : "h-full w-0.5 hover:bg-primary/40"} />
    </View>
  );
}

export function Sidebar(props: SidebarProps) {
  const { app, config } = props;
  // ビュー切り替えのタブは横に並べてはみ出た分をスクロールする。マウスの縦のホイールでも横へ送る
  const drop = createSidebarDrop();
  const dropOrder = () =>
    untracked(workspaces).map((w) => ({
      workspaceId: w.workspaceId,
      boardIds: w.boards.map((b) => b.boardId),
    }));
  const viewTabs = signal<ScrollRef | null>(null);
  const viewTabsScroll = signal({ x: 0, max: 0 });
  const scrollViewTabs = (e: WheelEvent) => {
    const ref = untracked(viewTabs);
    if (!ref || Math.abs(e.delta.y) <= Math.abs(e.delta.x)) return;
    const { x, max } = untracked(viewTabsScroll);
    const step = e.deltaMode === "lines" ? e.delta.y * WHEEL_LINE_PX : e.delta.y;
    ref.scrollTo({ x: Math.min(Math.max(0, max), Math.max(0, x + step)), animated: false });
  };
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
    <View
      class="border-r border-sidebar-border bg-chrome"
      style={{ width: props.width?.() ?? DEFAULT_SIDEBAR_WIDTH }}
    >
      <If when={props.toolbar}>{(toolbar) => <SidebarToolbar {...toolbar()} />}</If>
      <If when={views().length > 1}>
        {() => (
          <Scroll
            testID="sidebar-view-tabs"
            horizontal
            class="h-6 border-b border-sidebar-border"
            scrollbar={false}
            ref={(node) => viewTabs.set(node)}
            onScroll={(e) =>
              viewTabsScroll.set({ x: e.offset.x, max: e.contentSize.width - e.size.width })
            }
            onWheel={(e) => scrollViewTabs(e)}
          >
            <View class="h-full flex-row items-stretch">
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
          </Scroll>
        )}
      </If>
      <View class="flex-1">
        <Each of={[customView()?.id ?? WORKSPACES_VIEW_ID]}>
          {(id) =>
            id() === WORKSPACES_VIEW_ID ? (
              <View class="flex-1 gap-1 p-1">
                <Each of={workspaces()} key={(w) => w.workspaceId}>
                  {(workspace) => (
                    <WorkspaceSection
                      {...props}
                      workspace={workspace}
                      drop={drop}
                      order={dropOrder}
                    />
                  )}
                </Each>
              </View>
            ) : (
              <BrowserTab
                app={app}
                config={config}
                tabId={`sidebar-${id()}`}
                url={customView()?.url ?? "about:blank"}
                visible
                keys={props.browserKeys}
              />
            )
          }
        </Each>
      </View>
      <If when={props.onResize}>
        {(onResize) => <SidebarResizer {...props} onResize={onResize()} />}
      </If>
    </View>
  );
}
