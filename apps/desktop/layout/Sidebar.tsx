// ウィンドウ左のサイドバー。ワークスペースとBoardの一覧（ブランチ・エージェント状態・フェーズ・ベル）と、
// 設定のcustomViewsを切り替えて出す。並べる中身の組み立てはコアのbuildSidebarWorkspaceItems。
// ビューの切り替えと中身はそれぞれタイルと同じ枠（appearanceのtileBorderRadius・tileGap）で囲んだ面に置く。

import {
  AnimatedValue,
  computed,
  type PressEvent,
  Scroll,
  signal,
  Text,
  untracked,
  View,
} from "nsh";
import { ContextMenu, MenuItem, MenuSeparator, Submenu, Tooltip } from "nsh/base";
import type { JSX } from "nsh/jsx-runtime";
import { validateLayoutPreset } from "../../../packages/core/layout-apply";
import { type LayoutListEntry, listResolvedLayouts } from "../../../packages/core/layout-presets";
import {
  agentStatusBadgeLabel,
  boardStateRows,
  buildSidebarWorkspaceItems,
  type SidebarBoardItem,
  type SidebarBoardStateRow,
  type SidebarBoardStatusLine,
  type SidebarWorkspaceItem,
  type SidebarWorkspaceSummary,
  summarizeWorkspace,
} from "../../../packages/core/sidebar-props";
import { type BrowserKeySink, BrowserTab } from "../browser/BrowserTab";
import type { AppConfig } from "../config/app-config";
import { createLayoutSource } from "../config/project-config";
import { focusFrameInsets } from "../../../packages/core/tile-corner";
import { Hint } from "../ui/hint";
import { HintLabel } from "../ui/hint-mode";
import { createPanWatcher } from "../ui/pointer-drag";
import {
  Bell,
  Check,
  ChevronDown,
  ChevronRight,
  CircleQuestionMark,
  Icon,
  type IconPaths,
  lucideIcon,
} from "../ui/icons";
import { SidebarToolbar, type SidebarToolbarProps } from "../ui/sidebar-toolbar";
import { spinClass, spinning } from "../ui/spin";
import type { AppState } from "./app-state";
import { createSidebarDrop, type SidebarDrop, type SidebarDropWorkspace } from "./sidebar-drop";
import { remoteHostContext } from "../server/host-context";
import { AddButton, HostTabs, type SidebarHosts } from "./SidebarHosts";

/** ワークスペース一覧のビューのid（customViewsのidとは重ならない。コアのWORKSPACES_VIEW_IDと同じ） */
export const WORKSPACES_VIEW_ID = "workspaces";

const MENU_CLASS = "min-w-40 max-w-80 rounded-md border border-border bg-popover p-1 shadow-md";
const MENU_ITEM_CLASS =
  "cursor-pointer flex-row items-center gap-1.5 rounded-sm px-2 py-1 hover:bg-accent focus:bg-accent";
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
  /**
   * 選んだプリセットを今すぐ適用し、起動時レイアウトにも紐づける（確認は呼ぶ側が取る）。
   * entry.errorがあるプリセットは適用せず、誤りの内容を見せる
   */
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
  /** 折りたたんだワークスペースのid。省略時はどれも折りたたまない */
  collapsed?: () => ReadonlySet<string>;
  /** ワークスペースの見出しの▶を押して折りたたみを切り替えた */
  onToggleCollapsed?: (workspaceId: string) => void;
  /** 右端の境目をドラッグしている間か。離すまで端末の大きさの変更を溜めてもらう */
  onResizingChange?: (resizing: boolean) => void;
  /** 繋いでいるホストのタブと、別の端末へ繋ぐ操作。省略時はタブを出さず、追加ボタンはワークスペースだけ */
  hosts?: SidebarHosts;
}

export const DEFAULT_SIDEBAR_WIDTH = 208;
export const MIN_SIDEBAR_WIDTH = 150;
export const MAX_SIDEBAR_WIDTH = 600;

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

const TRIANGLE_ALERT = lucideIcon("triangle-alert") ?? CircleQuestionMark;
const LOADER_CIRCLE = lucideIcon("loader-circle") ?? CircleQuestionMark;
const BOT = lucideIcon("bot") ?? CircleQuestionMark;
const LAYOUT_TEMPLATE = lucideIcon("layout-template") ?? CircleQuestionMark;
const FOLDER_X = lucideIcon("folder-x") ?? CircleQuestionMark;
const MAXIMIZE_2 = lucideIcon("maximize-2") ?? CircleQuestionMark;
const LAYERS = lucideIcon("layers") ?? CircleQuestionMark;

/** サイドバーの面（ビューの切り替え・中身）。タイルと同じ枠で囲む */
const PANEL_CLASS = "overflow-hidden border border-border bg-chrome";

/** ワークスペースのカードの枠の内側の余白(px)。Tailwindのp-1と同じ */
const CARD_PADDING = 4;

/** ステータスラインの文字。端末と同じく等幅で、Board名より一段小さくする */
const STATUS_TEXT_CLASS = "font-mono text-2xs";

/**
 * ステータスラインの1行。並び・取捨選択・接頭辞・文字色は設定（sidebar.boardStatus）で決まり、
 * ここは渡された1行を描くだけ。色の指定が無い行はクラスで既定色を当てる
 */
function StatusLine(props: { line: () => SidebarBoardStatusLine }) {
  const line = props.line;
  return (
    <Each of={[line()]}>
      {(l) => {
        const current = l();
        if (current.kind === "phase") {
          return (
            <View class="flex-row">
              <View
                class="rounded-xs bg-primary px-1"
                style={current.phase.color ? { backgroundColor: current.phase.color } : undefined}
              >
                <Text
                  class={`${STATUS_TEXT_CLASS} font-semibold text-primary-foreground line-clamp-1`}
                >
                  {current.phase.label}
                </Text>
              </View>
            </View>
          );
        }
        if (current.kind === "agent") {
          const blocked = current.agent.status === "blocked";
          const working = current.agent.status === "working";
          return (
            <View class="flex-row gap-1.5">
              {current.prefix === null ? (
                <View class="pt-0.5">
                  {working ? (
                    <View
                      testID={spinning() ? "sidebar-agent-spinner" : "sidebar-agent-spinner-paused"}
                      class={spinClass()}
                    >
                      <Icon icon={LOADER_CIRCLE} color="info" size={10} />
                    </View>
                  ) : (
                    <Icon
                      icon={blocked ? TRIANGLE_ALERT : BOT}
                      color={blocked ? "warning" : "muted-foreground"}
                      size={10}
                    />
                  )}
                </View>
              ) : (
                <Text class={`${STATUS_TEXT_CLASS} ${blocked ? "text-warning" : "text-info"}`}>
                  {current.prefix}
                </Text>
              )}
              <Text
                class={`${STATUS_TEXT_CLASS} flex-1 line-clamp-2 ${blocked ? "text-warning/90" : "text-muted-foreground"}`}
                style={current.color === null ? undefined : { color: current.color }}
              >
                {current.agent.statusText ?? agentStatusBadgeLabel(current.agent.status) ?? ""}
              </Text>
            </View>
          );
        }
        return (
          <View class="flex-row items-center gap-1.5">
            <If when={current.prefix}>
              {(prefix) => <Text class={`${STATUS_TEXT_CLASS} text-info/80`}>{prefix()}</Text>}
            </If>
            <Text
              class={`${STATUS_TEXT_CLASS} flex-1 line-clamp-1 text-muted-foreground`}
              style={current.color === null ? undefined : { color: current.color }}
            >
              {current.value}
            </Text>
          </View>
        );
      }}
    </Each>
  );
}

/** ドラッグ中のもの */
type SidebarDragging =
  | { kind: "board"; boardId: string; workspaceId: string }
  | { kind: "workspace"; workspaceId: string };

/** 今離すと落ちる先。`index`は動かすものを抜いた並びでの位置 */
type SidebarDropTarget =
  | { kind: "board"; workspaceId: string; index: number }
  | { kind: "workspace"; index: number };

/** 並び替えのドラッグの状態。落とし先はドラッグ中のガイド線と、離したときの移動で同じ計算を使う */
interface SidebarDnd {
  dragging: () => SidebarDragging | null;
  target: () => SidebarDropTarget | null;
  /** ドラッグを始めた。`translation`はpanで動かしている縦の移動量 */
  start(dragging: SidebarDragging, translation: AnimatedValue): void;
  /** 離した（`translation`は押した位置からの縦の移動量）。落とし先を返して状態を消す */
  end(translation: number | null): SidebarDropTarget | null;
}

type SectionProps = SidebarProps & {
  workspace: () => SidebarWorkspaceItem;
  drop: SidebarDrop;
  dnd: SidebarDnd;
  /** 並び替えの計算に使う、今のワークスペースとBoardの並び */
  order: () => readonly SidebarDropWorkspace[];
  /** ワークスペースの面の角丸（タイルの枠に揃える） */
  panelStyle: () => { borderRadius: number };
};

/** 並び替えの落とし先を示す線。行の高さを変えずに重ねて描く */
function DropGuide(props: { at: "before" | "after" }) {
  return (
    <View
      testID="sidebar-drop-guide"
      class="absolute inset-x-1 h-0.5 rounded-full bg-primary"
      style={{ ...(props.at === "before" ? { top: -2 } : { bottom: -2 }), pointerEvents: "none" }}
    />
  );
}

/** 動かすもの（`movingId`）を抜いた並び`ids`で、`id`の前後に線を引くか */
function guidePosition(
  ids: readonly string[],
  movingId: string,
  id: string,
  index: number,
): "before" | "after" | null {
  const rest = ids.filter((x) => x !== movingId);
  const at = rest.indexOf(id);
  if (at < 0) return null;
  if (index === at) return "before";
  if (index === rest.length && at === rest.length - 1) return "after";
  return null;
}

/**
 * Board行の塗りと枠。フォーカス中（ウィンドウで1つ）・他のワークスペースで切り替えると出てくるBoard・
 * それ以外の3段階に描き分ける。枠は無い行も透明で引き、状態が変わっても行の高さを揃える
 */
function boardRowStateClass(board: SidebarBoardItem): string {
  if (board.active) return "border-primary/50 bg-primary/15";
  if (board.lastOpened) return "border-border hover:bg-sidebar-accent";
  return "border-transparent hover:bg-sidebar-accent";
}

/** 折りたたんだワークスペースの見出しに並べる、応答待ち・作業中の数とベル。何も無ければ何も出さない */
function CollapsedSummary(props: { summary: () => SidebarWorkspaceSummary }) {
  return (
    <View testID="sidebar-workspace-summary" class="flex-row items-center gap-1.5">
      <If when={props.summary().blocked > 0}>
        {() => (
          <View class="flex-row items-center gap-0.5">
            <View class="size-1.5 rounded-full bg-warning" />
            <Text class="text-xs font-semibold text-warning">
              {String(props.summary().blocked)}
            </Text>
          </View>
        )}
      </If>
      <If when={props.summary().working > 0}>
        {() => (
          <View class="flex-row items-center gap-0.5">
            <View class="size-1.5 rounded-full bg-info" />
            <Text class="text-xs font-semibold text-info">{String(props.summary().working)}</Text>
          </View>
        )}
      </If>
      <If when={props.summary().bell}>{() => <Icon icon={Bell} color="warning" size={12} />}</If>
    </View>
  );
}

/** エージェントの状態の点の色 */
function agentDotClass(board: SidebarBoardItem): string {
  if (board.agent?.status === "working") return "bg-info";
  if (board.agent?.status === "blocked") return "bg-warning";
  return "bg-muted-foreground/30";
}

const TOOLTIP_CLASS =
  "max-w-80 gap-1 rounded-md border border-border bg-popover px-2 py-1 shadow-md";

const STATE_ICONS: Record<Exclude<SidebarBoardStateRow["kind"], "phase">, IconPaths> = {
  agent: BOT,
  bell: Bell,
  zoomed: MAXIMIZE_2,
  startup: LAYOUT_TEMPLATE,
  worktree: FOLDER_X,
};

/** Board行のツールチップ。アイコンだけでは読み取りにくい状態を文で並べる */
function BoardStateTooltip(props: { board: SidebarBoardItem; rows: SidebarBoardStateRow[] }) {
  // 上下に出すと隣のBoard行へ移るマウスの進路を塞ぐため、右（タイル側）へ出す
  return (
    <Tooltip class={TOOLTIP_CLASS} placement="right" align="start">
      <Each of={props.rows} key={(row) => row.kind}>
        {(row) => (
          <View class="flex-row items-start gap-1.5">
            <View class="size-3 items-center justify-center pt-0.5">
              {row().kind === "phase" ? (
                <View
                  class="size-2 rounded-full bg-primary"
                  style={
                    props.board.phase?.color
                      ? { backgroundColor: props.board.phase.color }
                      : undefined
                  }
                />
              ) : (
                <Icon
                  icon={STATE_ICONS[row().kind as keyof typeof STATE_ICONS]}
                  color="muted-foreground"
                  size={12}
                />
              )}
            </View>
            <Text class="flex-1 text-xs text-popover-foreground">{row().text}</Text>
          </View>
        )}
      </Each>
    </Tooltip>
  );
}

/** 押したのがダブルクリックか（PressEventを渡さないバックエンドでは常にfalse） */
function isDoubleClick(e: PressEvent | undefined): boolean {
  return (e?.clickCount ?? 0) >= 2;
}

function BoardRow(
  props: SectionProps & { board: () => SidebarBoardItem; guide: () => "before" | "after" | null },
) {
  const { app, workspace, board } = props;
  const drag = new AnimatedValue(0);
  const dragging = signal(false);
  const row = (
    <View
      testID="sidebar-board"
      pan={{ y: drag }}
      onPanStart={() => {
        dragging.set(true);
        props.dnd.start(
          {
            kind: "board",
            boardId: board().boardId,
            workspaceId: workspace().workspaceId,
          },
          drag,
        );
      }}
      onPanEnd={(e) => {
        dragging.set(false);
        drag.set(0);
        const target = props.dnd.end(e.cancelled ? null : e.translation.y);
        if (target?.kind !== "board") return;
        const boardId = board().boardId;
        if (target.workspaceId === workspace().workspaceId) {
          app.manager.moveBoard(boardId, target.index);
        } else {
          app.manager.moveBoardToWorkspace(boardId, target.workspaceId, target.index);
        }
      }}
      class={`cursor-pointer gap-0.5 rounded-md border px-1.5 py-1 ${boardRowStateClass(board())}`}
      tooltip={(() => {
        const rows = boardStateRows(board());
        return rows.length > 0 ? <BoardStateTooltip board={board()} rows={rows} /> : undefined;
      })()}
      onPress={(e) => {
        if (isDoubleClick(e)) {
          props.actions.renameBoard(board().boardId, board().label);
          return;
        }
        app.manager.switchWorkspace(workspace().workspaceId);
        app.manager.switchBoard(board().boardId);
      }}
    >
      <View class="flex-row items-center gap-1.5">
        <View
          testID="sidebar-board-dot"
          class={`size-1.5 rounded-full ${agentDotClass(board())}`}
        />
        <Text
          class={
            board().active
              ? "flex-1 line-clamp-1 text-xs font-medium text-sidebar-foreground"
              : "flex-1 line-clamp-1 text-xs text-sidebar-foreground"
          }
        >
          {board().label}
        </Text>
        <If when={board().startup}>
          {(startup) => (
            // 起動時に組み直すBoardだけ色を付ける。プリセット名を覚えているだけのBoardは
            // 起動時の見た目が変わらないため、区別が付く程度に落とす
            <View
              testID="sidebar-board-startup"
              class={startup().restoreMode === "layout" ? "" : "opacity-40"}
            >
              <Icon
                icon={LAYOUT_TEMPLATE}
                color={startup().restoreMode === "layout" ? "info" : "muted-foreground"}
                size={12}
              />
            </View>
          )}
        </If>
        <If when={board().worktreeMissing}>
          {() => <Icon icon={FOLDER_X} color="warning" size={12} />}
        </If>
        <If when={board().zoomed}>
          {() => (
            <View testID="sidebar-board-zoomed">
              <Icon icon={MAXIMIZE_2} color="muted-foreground" size={12} />
            </View>
          )}
        </If>
        <If when={board().bell}>{() => <Icon icon={Bell} color="warning" size={12} />}</If>
      </View>
      <If when={board().statusItems.length > 0}>
        {() => (
          <View class="flex-row gap-1.5 pb-0.5">
            <View class="ml-0.5 w-0.5 rounded-full bg-muted-foreground/20" />
            <View class="flex-1">
              <Each of={board().statusItems} key={(line) => line.id}>
                {(line) => <StatusLine line={line} />}
              </Each>
            </View>
          </View>
        )}
      </If>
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
  // 最後の1つでも、他にワークスペースがあればBoard 0個の状態で残せる。
  // ワークスペースも1つだけなら閉じるとウィンドウごと畳むことになるため閉じさせない
  const canClose = () => workspace().boards.length > 1 || props.order().length > 1;
  const loadLayouts = () => {
    layouts.set(null);
    const boardId = board().boardId;
    const cwd = app.manager.getBoardFocusedCwd(boardId);
    const remote = remoteHostContext();
    // 接続先のBoardのプロジェクトのレイアウトは、接続先のディスクにあるので接続先に聞く
    (remote
      ? remote.listLayouts(cwd ?? null)
      : listResolvedLayouts(
          cwd,
          createLayoutSource(props.config.resolved().layouts),
          // 開いてから失敗するのでは理由が分からないので、選ぶ前に誤りを見せる
          (preset) => validateLayoutPreset(preset, props.config.resolved().shellProfiles),
        )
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
      <If when={props.guide()}>{(at) => <DropGuide at={at()} />}</If>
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
                  class="size-2 rounded-full bg-primary"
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
                    <If when={entry().error !== undefined}>
                      {() => (
                        <View testID="sidebar-layout-error">
                          <Icon icon={TRIANGLE_ALERT} color="warning" size={12} />
                        </View>
                      )}
                    </If>
                    <If when={entry().projectRoot !== null}>
                      {() => <Text class="text-xs text-muted-foreground">project</Text>}
                    </If>
                  </View>
                  <If when={entry().error !== undefined}>
                    {() => (
                      <Text class="text-xs text-warning">設定に誤りがあります（選ぶと詳細）</Text>
                    )}
                  </If>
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
          disabled={!canClose()}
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
  const cardFrame = () =>
    focusFrameInsets(
      props.config.appearance().focusedTileBorderWidth,
      workspace().active,
      CARD_PADDING,
    );
  const drag = new AnimatedValue(0);
  const dragging = signal(false);
  const collapsed = () => props.collapsed?.().has(workspace().workspaceId) ?? false;
  const boardIds = () => workspace().boards.map((b) => b.boardId);
  /** ワークスペースを並び替えるドラッグで、この区画の前後に線を引くか */
  const workspaceGuide = () => {
    const d = props.dnd.dragging();
    const t = props.dnd.target();
    if (d?.kind !== "workspace" || t?.kind !== "workspace") return null;
    const ids = props.order().map((w) => w.workspaceId);
    return guidePosition(ids, d.workspaceId, workspace().workspaceId, t.index);
  };
  /** Boardのドラッグの落とし先がこの区画か */
  const boardTargetHere = () => {
    const d = props.dnd.dragging();
    const t = props.dnd.target();
    if (d?.kind !== "board" || t?.kind !== "board") return null;
    return t.workspaceId === workspace().workspaceId ? { moving: d.boardId, index: t.index } : null;
  };
  // 折りたたみ中や空の区画には行間が無いので、見出しを光らせて落とし先を示す
  const headerIsTarget = () => {
    const here = boardTargetHere();
    if (!here) return false;
    return collapsed() || boardIds().filter((id) => id !== here.moving).length === 0;
  };
  const boardGuide = (boardId: string) => {
    const here = boardTargetHere();
    if (!here || headerIsTarget()) return null;
    return guidePosition(boardIds(), here.moving, boardId, here.index);
  };
  const header = (
    <View
      testID="sidebar-workspace"
      class={
        headerIsTarget()
          ? "cursor-pointer flex-row items-center gap-1 rounded-md border border-primary bg-primary/20 py-1 pr-2 pl-1"
          : "cursor-pointer flex-row items-center gap-1 rounded-md border border-transparent py-1 pr-2 pl-1"
      }
      pan={{ y: drag }}
      onPanStart={() => {
        dragging.set(true);
        props.dnd.start(
          {
            kind: "workspace",
            workspaceId: workspace().workspaceId,
          },
          drag,
        );
      }}
      onPanEnd={(e) => {
        dragging.set(false);
        drag.set(0);
        const target = props.dnd.end(e.cancelled ? null : e.translation.y);
        if (target?.kind === "workspace") {
          app.manager.moveWorkspace(workspace().workspaceId, target.index);
        }
      }}
      onPress={(e) => {
        if (isDoubleClick(e)) {
          props.actions.renameWorkspace(workspace().workspaceId, workspace().label);
          return;
        }
        app.manager.switchWorkspace(workspace().workspaceId);
      }}
    >
      <View
        testID="sidebar-workspace-toggle"
        accessibilityLabel={collapsed() ? "展開" : "折りたたむ"}
        class="cursor-pointer size-4 items-center justify-center rounded-sm hover:bg-sidebar-accent"
        onPress={() => props.onToggleCollapsed?.(workspace().workspaceId)}
      >
        <Icon icon={collapsed() ? ChevronRight : ChevronDown} color="muted-foreground" size={12} />
      </View>
      <View class="flex-1 flex-row items-center gap-1">
        <Text
          class={
            workspace().active
              ? "line-clamp-1 text-xs font-semibold text-sidebar-foreground"
              : "line-clamp-1 text-xs font-semibold text-muted-foreground"
          }
          style={{ flexShrink: 1 }}
        >
          {workspace().label}
        </Text>
        {/* 今いるBoardの行を隠したときは、見出しにその名前を出して居場所を見失わないようにする */}
        <If when={collapsed() ? workspace().boards.find((b) => b.active) : undefined}>
          {(board) => (
            <Text
              testID="sidebar-workspace-current-board"
              class="line-clamp-1 text-xs font-medium text-primary"
              style={{ flexShrink: 1 }}
            >
              {`/ ${board().label}`}
            </Text>
          )}
        </If>
      </View>
      <If when={collapsed() ? summarizeWorkspace(workspace()) : undefined}>
        {(summary) => <CollapsedSummary summary={summary} />}
      </If>
      <View class="rounded-full bg-secondary px-1.5">
        <Text class="text-xs text-muted-foreground">{String(workspace().boards.length)}</Text>
      </View>
      <HintLabel id={`workspace:${workspace().workspaceId}`} />
    </View>
  );
  return (
    // ワークスペース1つをタイルと同じ枠の面にして、どこからどこまでが1つのワークスペースかを枠で区切る。
    // フォーカス中のワークスペースはタイルと同じくprimary色の太い枠（appearanceのfocusedTileBorderWidth）にする
    <View
      testID={workspace().active ? "sidebar-workspace-card-active" : "sidebar-workspace-card"}
      class={`${dragging() ? "bg-sidebar-accent" : "bg-chrome"} ${workspace().active ? "border-primary" : "border-border"}`}
      style={{
        ...props.panelStyle(),
        ...cardFrame(),
        transform: [{ translateY: drag }],
        zIndex: dragging() ? 1 : 0,
      }}
      onLayout={(e) =>
        props.drop.setWorkspaceSpan(workspace().workspaceId, {
          top: e.bounds.origin.y,
          height: e.bounds.size.height,
        })
      }
    >
      <If when={workspaceGuide()}>{(at) => <DropGuide at={at()} />}</If>
      <ContextMenu trigger={header} popupClass={MENU_CLASS}>
        <MenuItem
          class={MENU_ITEM_CLASS}
          onSelect={() => app.manager.newBoard(workspace().workspaceId)}
        >
          <MenuText>Boardを追加</MenuText>
        </MenuItem>
        <MenuItem class={MENU_ITEM_CLASS} onSelect={() => app.manager.newWorkspace()}>
          <MenuText>新しいワークスペース</MenuText>
        </MenuItem>
        <MenuSeparator class={MENU_SEPARATOR_CLASS} />
        <MenuItem
          class={MENU_ITEM_CLASS}
          onSelect={() => props.actions.renameWorkspace(workspace().workspaceId, workspace().label)}
        >
          <MenuText>名前を変更</MenuText>
        </MenuItem>
        <MenuItem
          class={MENU_ITEM_CLASS}
          destructive
          // 最後の1つを閉じるとウィンドウごと畳むことになるため閉じさせない
          disabled={props.order().length === 1}
          onSelect={() => props.actions.closeWorkspace(workspace().workspaceId, workspace().label)}
        >
          <MenuText>ワークスペースを削除</MenuText>
        </MenuItem>
      </ContextMenu>
      <If when={!collapsed()}>
        {() => (
          <View
            class="gap-0.5 px-1"
            onLayout={(e) => props.drop.setBoardListTop(workspace().workspaceId, e.bounds.origin.y)}
          >
            <Each of={workspace().boards} key={(b) => b.boardId}>
              {(board) => (
                <BoardRow {...props} board={board} guide={() => boardGuide(board().boardId)} />
              )}
            </Each>
            <If when={workspace().popup}>
              {(popup) => (
                <View
                  class="cursor-pointer rounded-md px-1.5 py-1 hover:bg-sidebar-accent"
                  tooltip={
                    popup().visible ? undefined : (
                      <Tooltip class={TOOLTIP_CLASS}>
                        <Text class="text-xs text-popover-foreground">
                          最小化中のポップアップ（クリックで再表示）
                        </Text>
                      </Tooltip>
                    )
                  }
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
        )}
      </If>
    </View>
  );
}

/** 幅を、サイドバーとして使える範囲へ丸める */
export function clampSidebarWidth(width: number): number {
  return Math.round(Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width)));
}

/**
 * サイドバーの右端の境目。ドラッグ中は`onLiveWidth`で幅を動かし（保存はしない）、離したら`onResize`で決める
 */
function SidebarResizer(
  props: SidebarProps & {
    onResize: (width: number) => void;
    onLiveWidth: (width: number | null) => void;
  },
) {
  const drag = new AnimatedValue(0);
  const dragging = signal(false);
  const watching = createPanWatcher();
  const startWidth = () => props.width?.() ?? DEFAULT_SIDEBAR_WIDTH;
  return (
    <View
      testID="sidebar-resizer"
      class="absolute inset-y-0 right-0 w-2 items-end"
      style={{ cursor: "col-resize" }}
      pan={{ x: drag }}
      onPanStart={() => {
        dragging.set(true);
        const from = startWidth();
        watching.start(drag, (dx) => props.onLiveWidth(clampSidebarWidth(from + dx)));
      }}
      onPanEnd={(e) => {
        watching.stop();
        dragging.set(false);
        drag.set(0);
        const from = startWidth();
        props.onLiveWidth(null);
        if (e.cancelled) return;
        props.onResize(clampSidebarWidth(from + e.translation.x));
      }}
    >
      <View class={dragging() ? "h-full w-0.5 bg-primary" : "h-full w-0.5 hover:bg-primary/40"} />
    </View>
  );
}

/** ビュー切り替えのボタン。ワークスペース一覧はアイコン、customViewは設定のicon（絵文字1つを想定）を出す */
function ViewButton(props: {
  view: { id: string; name: string; icon: string | null };
  active: boolean;
  onPress: () => void;
}) {
  return (
    <View
      testID="sidebar-view-button"
      accessibilityLabel={props.view.name}
      class={
        props.active
          ? "cursor-pointer size-6 items-center justify-center rounded-sm border border-primary bg-primary/20"
          : "cursor-pointer size-6 items-center justify-center rounded-sm border border-transparent hover:bg-sidebar-accent"
      }
      tooltip={<Hint label={props.view.name} />}
      onPress={props.onPress}
    >
      {props.view.icon === null ? (
        <Icon icon={LAYERS} color={props.active ? "foreground" : "muted-foreground"} size={12} />
      ) : (
        <Text class="text-xs text-sidebar-foreground">{props.view.icon}</Text>
      )}
    </View>
  );
}

export function Sidebar(props: SidebarProps) {
  const { app, config } = props;
  // 境目をドラッグしている間の幅（離すまで保存しない）
  const liveWidth = signal<number | null>(null);
  const drop = createSidebarDrop();
  const dropOrder = () =>
    untracked(workspaces).map((w) => ({
      workspaceId: w.workspaceId,
      boardIds: w.boards.map((b) => b.boardId),
    }));
  const collapsedNow = (workspaceId: string) =>
    untracked(() => props.collapsed?.().has(workspaceId) ?? false);
  const dragging = signal<SidebarDragging | null>(null);
  const dropTarget = signal<SidebarDropTarget | null>(null, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  const targetOf = (d: SidebarDragging, translation: number): SidebarDropTarget | null => {
    if (d.kind === "workspace") {
      const ids = dropOrder().map((w) => w.workspaceId);
      const index = drop.workspaceIndex(ids, d.workspaceId, translation);
      return index === null ? null : { kind: "workspace", index };
    }
    // 折りたたんだ区画のBoardの行は描いていない（位置が古い）ので、行間ではなく区画の末尾へ落とす
    const order = dropOrder().map((w) =>
      collapsedNow(w.workspaceId) ? { ...w, boardIds: [] } : w,
    );
    const target = drop.boardTarget(order, d.workspaceId, d.boardId, translation);
    if (!target) return null;
    if (!collapsedNow(target.workspaceId)) return { kind: "board", ...target };
    const rest = dropOrder()
      .find((w) => w.workspaceId === target.workspaceId)
      ?.boardIds.filter((id) => id !== d.boardId);
    return { kind: "board", workspaceId: target.workspaceId, index: rest?.length ?? 0 };
  };
  const watching = createPanWatcher();
  const dnd: SidebarDnd = {
    dragging,
    target: dropTarget,
    start(d, translation) {
      dragging.set(d);
      dropTarget.set(null);
      watching.start(translation, (y) => dropTarget.set(targetOf(d, y)));
    },
    end(translation) {
      watching.stop();
      const d = untracked(dragging);
      dragging.set(null);
      dropTarget.set(null);
      return d && translation !== null ? targetOf(d, translation) : null;
    },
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
    { id: WORKSPACES_VIEW_ID, name: "Workspaces", icon: null },
    ...config.resolved().customViews.map((v) => ({ id: v.id, name: v.name, icon: v.icon })),
  ];
  const look = () => config.appearance();
  const panelStyle = () => ({ borderRadius: look().tileBorderRadius });
  const customView = () => config.resolved().customViews.find((v) => v.id === props.view());
  return (
    <View style={{ width: liveWidth() ?? props.width?.() ?? DEFAULT_SIDEBAR_WIDTH }}>
      <If when={props.toolbar}>{(toolbar) => <SidebarToolbar {...toolbar()} />}</If>
      {/* 右はタイルの並ぶ領域が同じ幅の余白を持つので空けない */}
      <View
        class="flex-1"
        style={{
          paddingLeft: look().tileGap,
          paddingTop: look().tileGap,
          paddingBottom: look().tileGap,
          gap: look().tileGap,
        }}
      >
        <If when={views().length > 1}>
          {() => (
            <View
              testID="sidebar-view-tabs"
              class={`${PANEL_CLASS} flex-row flex-wrap gap-1 p-1`}
              style={panelStyle()}
            >
              <Each of={views()} key={(v) => v.id}>
                {(v) => (
                  <ViewButton
                    view={v()}
                    active={v().id === props.view()}
                    onPress={() => props.onSelectView(v().id)}
                  />
                )}
              </Each>
            </View>
          )}
        </If>
        <View class="flex-1">
          <Each of={[customView()?.id ?? WORKSPACES_VIEW_ID]}>
            {(id) =>
              id() === WORKSPACES_VIEW_ID ? (
                // ワークスペースはそれぞれが枠付きの面なので、一覧全体は面で囲まずタイルと同じ間隔で並べる
                <View class="flex-1" style={{ gap: look().tileGap }}>
                  <If when={props.hosts}>
                    {(hosts) => <HostTabs hosts={hosts()} panelStyle={panelStyle} />}
                  </If>
                  <Scroll testID="sidebar-workspaces" class="flex-1">
                    <View style={{ gap: look().tileGap }}>
                      <Each of={workspaces()} key={(w) => w.workspaceId}>
                        {(workspace) => (
                          <WorkspaceSection
                            {...props}
                            workspace={workspace}
                            panelStyle={panelStyle}
                            drop={drop}
                            dnd={dnd}
                            order={dropOrder}
                          />
                        )}
                      </Each>
                      <AddButton
                        hosts={props.hosts}
                        onNewWorkspace={() => app.manager.newWorkspace()}
                        panelStyle={panelStyle}
                      />
                    </View>
                  </Scroll>
                </View>
              ) : (
                <View class={`${PANEL_CLASS} flex-1`} style={panelStyle()}>
                  <BrowserTab
                    app={app}
                    config={config}
                    tabId={`sidebar-${id()}`}
                    url={customView()?.url ?? "about:blank"}
                    visible
                    keys={props.browserKeys}
                  />
                </View>
              )
            }
          </Each>
        </View>
      </View>
      <If when={props.onResize}>
        {(onResize) => (
          <SidebarResizer
            {...props}
            onResize={onResize()}
            onLiveWidth={(w) => {
              liveWidth.set(w);
              props.onResizingChange?.(w !== null);
            }}
          />
        )}
      </If>
    </View>
  );
}
