// アクティブなBoardのタイルを描く。分割は比率どおりに並べ、タイルにはタブバーと、
// アクティブなタブの端末を置く。

import {
  defaultAppearance,
  type KeybindAction,
  type ResolvedAppearanceConfig,
  type ShellProfile,
} from "@niwaterm/config";
import { Clipboard, computed, effect, signal, Text, untracked, View } from "nsh";
import { AlertDialog, Dialog, Input } from "nsh/base";
import { TerminalPane } from "niwaterm-native";
import type {
  CommandTemplateAction,
  PreparedCommandTemplate,
} from "../../../src/core/command-template";
import { resolveShellProfileCommand } from "../../../src/core/shell-profiles";
import { commandTemplateContextOf } from "../../../src/core/tab-context";
import { shortcutLabelForAction } from "../../../src/core/shortcut-label";
import { buildSidebarWorkspaceItems } from "../../../src/core/sidebar-props";
import { tileContentInset } from "../../../src/core/tile-corner";
import type { TabId, TileLeaf, TileNode } from "../../../src/core/tile-layout";
import type { AppState } from "./app-state";
import { PopupView } from "./PopupView";
import { Sidebar, type SidebarActions, WORKSPACES_VIEW_ID } from "./Sidebar";
import { TabBar } from "./TabBar";
import { BrowserTab } from "../browser/BrowserTab";
import type { AppConfig } from "../config/app-config";
import type { SidebarToolbarProps } from "../ui/sidebar-toolbar";
import { CommandPalette } from "../ui/command-palette";
import { CommandTemplateDialog } from "../ui/command-template-dialog";
import { hostPlatform } from "../host-platform";
import { buildPaletteItems, type PaletteItem } from "../ui/command-palette-items";

interface BoardViewProps {
  app: AppState;
  fontSize: () => number | null;
  lineHeight: () => number | null;
  /** CSSのfont-familyの並び。省略時はOSの等幅フォント */
  fontFamily?: () => string | null;
  /** prefixキーの後の2打目を待つ間。フォーカス中の端末は打った文字を送らない */
  holdInput: () => boolean;
  /** `holdInput`のあいだに文字・キーが打たれた */
  onHeldKey: () => void;
  /** 設定。ブラウザタブ（カスタムビュー）を描くのに使う。省略時はブラウザタブを描かない */
  config?: AppConfig;
  /** 新しいタブのシェルの選択肢。省略時は既定のシェルだけ */
  shellProfiles?: () => ShellProfile[];
  /** サイドバーを出すか。省略時は出さない */
  sidebarVisible?: () => boolean;
  /** サイドバーに出すビュー（`workspaces`かcustomViewのid） */
  sidebarView?: () => string;
  onSelectSidebarView?: (viewId: string) => void;
  /** サイドバー上端のツールバー。省略時は出さない */
  sidebarToolbar?: SidebarToolbarProps;
  /** コマンドパレット。省略時は出さない */
  commandPalette?: {
    /** このウィンドウに出しているか */
    open: () => boolean;
    close(): void;
    /** 選ばれたキーバインドのアクションを行う */
    runAction(action: Exclude<KeybindAction, "command-palette">): void;
  };
  /** 名前を変えるよう頼まれたタブ（キーバインドのrename-tab）。入力欄を開いたらnullへ戻す */
  renameRequest?: { (): TabId | null; set(value: TabId | null): void };
}

/** 入力欄を開いているコマンドテンプレート */
interface OpenTemplate {
  id: string;
  /** 送り先のタブ（開いたときにフォーカスしていたタイルのアクティブなタブ） */
  tabId: string | null;
  /** 選択肢を取り寄せている間はnull */
  template: PreparedCommandTemplate | null;
}

/** 名前を変えているもの */
interface Renaming {
  kind: "tab" | "board" | "workspace";
  id: string;
  name: string;
}

const RENAME_TITLES: Record<Renaming["kind"], string> = {
  tab: "タブの名前を変更",
  board: "Boardの名前を変更",
  workspace: "ワークスペースの名前を変更",
};

/** OSの確認ダイアログで確かめてから`action`を行う */
async function confirmThen(title: string, description: string, action: () => void): Promise<void> {
  const result = await AlertDialog.show({
    title,
    description,
    actions: [
      { id: "cancel", label: "キャンセル", role: "cancel" },
      { id: "ok", label: "削除", role: "destructive" },
    ],
    closeOnEscape: true,
  });
  if (result.action === "ok") action();
}

/** BoardViewの中の部品へ配るもの */
interface TileProps extends BoardViewProps {
  onRename(tabId: TabId, current: string): void;
  /** フォーカス中のタイルの端末へ入力を戻す */
  onRefocus(): void;
  /** 端末へ入力を戻している最中。いったんfalseにしてから戻すため */
  refocusing: () => boolean;
  /** ポップアップを出している間。タイルの端末は入力を受けない */
  popupVisible: () => boolean;
  /** 設定の見た目。設定が無ければ既定値 */
  look: () => ResolvedAppearanceConfig;
}

/** タイルの枠。角の丸みと、角が枠へ食い込まない内側の余白、設定の影を付ける */
function tileFrameStyle(look: ResolvedAppearanceConfig) {
  return {
    borderRadius: look.tileBorderRadius,
    padding: tileContentInset(look.tileBorderRadius),
    boxShadow: look.tileShadow === "none" ? undefined : look.tileShadow,
  };
}

/**
 * タブバーを重ね置き（高さを取らず、タイル上端へマウスを寄せた間だけ出す）にするか。
 * タブが2つ以上あるタイルは見分けるためにタブバーが常に要る。ブラウザタブはネイティブの
 * WebViewが手前に描かれ、重ねたバーが隠れるので対象外
 */
function isTabBarOverlaid(
  look: ResolvedAppearanceConfig,
  tabCount: number,
  activeIsBrowser: boolean,
): boolean {
  return look.tabBar === "auto" && tabCount === 1 && !activeIsBrowser;
}

/**
 * 重ね置きのタブバーを呼び出すタイル上端からの帯の高さ(px)。バー1本分にすると、
 * 出たバーがターミナル1行目のクリック・選択・マウスレポートを吸ってしまうので細くする
 */
const TAB_BAR_REVEAL_EDGE = 4;

function findLeaf(node: TileNode, tileId: string): TileLeaf | null {
  if (node.kind === "leaf") return node.id === tileId ? node : null;
  return findLeaf(node.first, tileId) ?? findLeaf(node.second, tileId);
}

function TileView(props: TileProps & { tile: TileLeaf }) {
  const { app, tile } = props;
  const tabId: TabId = tile.activeTabId;
  const focused = computed(() => app.view().focusedTileId === tile.id);
  // セッションが起動したら（番号が変わったら）端末の部品を作り直す
  const sessionKey = computed(() => app.view().sessionIds[tabId] ?? 0);
  // タイルのブラウザタブ。CLIから中身を読めるよう、前面でないものも隠して描いておく
  const browserTabIds = computed(
    () => tile.tabIds.filter((id) => app.view().browserUrls[id] !== undefined),
    { equals: (a, b) => a.join() === b.join() },
  );
  const browserActive = () => app.view().browserUrls[tabId] !== undefined;
  // 背面のタブは描かないが、PTYの起動を待っているものには前面のタブと同じ大きさを配って起動させる
  const resize = (cols: number, rows: number, cellWidth: number, cellHeight: number) => {
    app.manager.handleResize(tabId, cols, rows, cellWidth, cellHeight);
    for (const other of tile.tabIds) {
      if (other === tabId || app.view().sessionIds[other] !== null) continue;
      app.manager.handleResize(other, cols, rows, cellWidth, cellHeight);
    }
  };
  const overlaid = () => isTabBarOverlaid(props.look(), tile.tabIds.length, browserActive());
  // 呼び出しの帯とバーのどちらかにマウスがあれば出す（帯だけだと、バーへ手を伸ばした瞬間に引っ込む）
  const edgeHovered = signal(false);
  const barHovered = signal(false);
  const revealed = () => edgeHovered() || barHovered();
  const inset = () => tileContentInset(props.look().tileBorderRadius);
  const tabBar = () => (
    <TabBar
      app={app}
      tile={tile}
      shellProfiles={() => props.shellProfiles?.() ?? []}
      browserUrl={
        props.config
          ? () => props.config?.resolved().browser.defaultUrl ?? "about:blank"
          : undefined
      }
      newTabShortcut={() => {
        const keybindings = props.config?.resolved().keybindings;
        return keybindings ? shortcutLabelForAction(keybindings, "new-tab") : undefined;
      }}
      onRename={(tabId, current) => props.onRename(tabId, current)}
      onRefocus={() => props.onRefocus()}
    />
  );
  return (
    <View
      class={
        focused()
          ? "flex-1 overflow-hidden border border-primary"
          : "flex-1 overflow-hidden border border-border"
      }
      style={tileFrameStyle(props.look())}
    >
      <If when={!overlaid()}>{() => tabBar()}</If>
      <View class="flex-1">
        <Each of={[sessionKey()]}>
          {(id) => (
            <TerminalPane
              session={id() === 0 ? null : id()}
              fontSize={props.fontSize()}
              lineHeight={props.lineHeight()}
              fontFamily={props.fontFamily?.() ?? null}
              // 背景画像はウィンドウの地に敷くので、端末の既定の地は塗らずに見せる
              backgroundOpacity={
                props.look().backgroundImage === "none" ? props.look().backgroundOpacity : 0
              }
              focus={focused() && !props.refocusing() && !props.popupVisible() && !browserActive()}
              holdInput={props.holdInput()}
              onHeldKey={() => props.onHeldKey()}
              onResize={(e) => resize(e.cols, e.rows, e.cellWidth, e.cellHeight)}
              onFocus={() => {
                if (app.manager.getFocusedTileId() !== tile.id) app.manager.focusTile(tile.id);
              }}
            />
          )}
        </Each>
        <If when={props.config}>
          {(config) => (
            <Each of={browserTabIds()}>
              {(id) => (
                <BrowserTab
                  app={app}
                  config={config()}
                  tabId={id()}
                  url={untracked(() => app.view().browserUrls[id()] ?? "")}
                  visible={id() === tabId}
                />
              )}
            </Each>
          )}
        </If>
      </View>
      <If when={overlaid()}>
        {() => (
          <View
            testID="tab-bar-reveal-edge"
            class="absolute inset-x-0 top-0"
            style={{ height: TAB_BAR_REVEAL_EDGE }}
            onMouseEnter={() => edgeHovered.set(true)}
            onMouseLeave={() => edgeHovered.set(false)}
          />
        )}
      </If>
      <If when={overlaid()}>
        {() => (
          // 出し入れは不透明度だけで行う。高さを出し入れすると、出るたびに端末のcols/rowsが
          // 振り直されてTUIが再描画される
          <View
            class="absolute border-b border-border"
            style={{
              top: inset(),
              left: inset(),
              right: inset(),
              opacity: revealed() ? 1 : 0,
              pointerEvents: revealed() ? "auto" : "none",
              transitionProperty: "opacity",
              transitionDuration: 100,
            }}
            onMouseEnter={() => barHovered.set(true)}
            onMouseLeave={() => barHovered.set(false)}
          >
            {tabBar()}
          </View>
        )}
      </If>
      <If when={!focused() && props.look().inactiveTileDim > 0}>
        {() => (
          <View
            class="absolute inset-0 bg-overlay"
            style={{ opacity: props.look().inactiveTileDim, pointerEvents: "none" }}
          />
        )}
      </If>
    </View>
  );
}

/** 表示していないBoardのタイル。見えない所で同じ形に並べ、大きさが分かったらPTYを起動させる */
function MeasureTile(props: TileProps & { tile: TileLeaf; pending: TabId[] }) {
  const { app, tile } = props;
  const targets = tile.tabIds.filter((id) => props.pending.includes(id));
  const overlaid = () =>
    isTabBarOverlaid(
      props.look(),
      tile.tabIds.length,
      app.view().browserUrls[tile.activeTabId] !== undefined,
    );
  return (
    <View class="flex-1 overflow-hidden border border-border" style={tileFrameStyle(props.look())}>
      {/* タブバーと同じ高さを空け、端末の部分の大きさを表示中のタイルと揃える */}
      <If when={!overlaid()}>{() => <View class="h-6" />}</If>
      <TerminalPane
        session={null}
        fontSize={props.fontSize()}
        lineHeight={props.lineHeight()}
        fontFamily={props.fontFamily?.() ?? null}
        focus={false}
        holdInput={false}
        onResize={(e) => {
          for (const id of targets) {
            app.manager.handleResize(id, e.cols, e.rows, e.cellWidth, e.cellHeight);
          }
        }}
      />
    </View>
  );
}

function NodeView(props: TileProps & { node: TileNode; pending?: TabId[] }) {
  const { node } = props;
  if (node.kind === "leaf") {
    if (props.pending) return <MeasureTile {...props} tile={node} pending={props.pending} />;
    return <TileView {...props} tile={node} />;
  }
  const row = node.direction === "row";
  return (
    <View
      class="flex-1"
      style={{ flexDirection: row ? "row" : "column", gap: props.look().tileGap }}
    >
      <View style={{ flexGrow: node.ratio, flexShrink: 1, flexBasis: 0 }}>
        <NodeView {...props} node={node.first} />
      </View>
      <View style={{ flexGrow: 1 - node.ratio, flexShrink: 1, flexBasis: 0 }}>
        <NodeView {...props} node={node.second} />
      </View>
    </View>
  );
}

export function BoardView(props: BoardViewProps) {
  // タイルの木が変わったときだけ組み直す（出力やフォーカスの移動では作り直さない）
  const tree = computed(
    () => {
      const v = props.app.view();
      if (!v.layout) return null;
      if (v.zoomedTileId) return findLeaf(v.layout, v.zoomedTileId) ?? v.layout;
      return v.layout;
    },
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  const pending = computed(() => props.app.view().pending, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  // 名前を変えているもの。入力欄の中身はnameに持つ
  const renaming = signal<Renaming | null>(null);
  // 端末の入力欄はfocusがfalseからtrueになったときにフォーカスを取るので、いったん外してから戻す
  const refocusing = signal(false);
  const refocus = () => {
    refocusing.set(true);
    setTimeout(() => refocusing.set(false), 0);
  };
  const closeRename = (commit: boolean) => {
    const current = renaming();
    renaming.set(null);
    if (commit && current) {
      const name = current.name.trim();
      const m = props.app.manager;
      if (current.kind === "tab") m.setTabName(current.id, name);
      else if (current.kind === "board") m.setBoardName(current.id, name);
      else m.setWorkspaceName(current.id, name);
    }
    refocus();
  };
  const tileProps: TileProps = {
    ...props,
    onRename: (tabId, current) => renaming.set({ kind: "tab", id: tabId, name: current }),
    onRefocus: refocus,
    refocusing,
    popupVisible: () => props.app.view().popup?.visible === true,
    look: () => props.config?.resolved().appearance ?? defaultAppearance,
  };
  effect(() => {
    const tabId = props.renameRequest?.();
    if (!tabId) return;
    // ウィンドウごとにBoardViewがあるので、そのタブを持つウィンドウだけが開く
    const owns = untracked(
      () => props.app.manager.hasTab(tabId) || props.app.manager.locateBrowserTab(tabId) !== null,
    );
    if (!owns) return;
    untracked(() => {
      renaming.set({ kind: "tab", id: tabId, name: props.app.view().tabNames[tabId] ?? tabId });
      props.renameRequest?.set(null);
    });
  });
  const paletteItems = () => {
    const config = props.config?.resolved();
    const v = props.app.view();
    const customViews = config?.customViews ?? [];
    return buildPaletteItems({
      shellProfiles: props.shellProfiles?.() ?? [],
      sidebarViews:
        customViews.length > 0
          ? [{ id: WORKSPACES_VIEW_ID, name: "Workspaces" }, ...customViews]
          : [],
      boardPhases: config?.board.phases ?? [],
      workspaces: buildSidebarWorkspaceItems(v.workspaces, v.activeWorkspaceId, [], []),
      commandTemplates: config?.commandTemplates.resolved() ?? [],
      shortcutLabelFor: (action) =>
        config ? shortcutLabelForAction(config.keybindings, action) : undefined,
    });
  };
  const closePalette = () => {
    if (!props.commandPalette?.open()) return;
    props.commandPalette.close();
    refocus();
  };
  const runPaletteItem = (item: PaletteItem) => {
    closePalette();
    const m = props.app.manager;
    const run = item.run;
    // 端末へフォーカスを戻し終えてから行う。名前の入力欄のようにフォーカスを取る操作が、
    // 戻ってきたフォーカスに奪われないようにする
    setTimeout(() => {
      switch (run.kind) {
        case "action":
          props.commandPalette?.runAction(run.action);
          return;
        case "shellProfile": {
          const tileId = m.getFocusedTileId();
          const resolved = resolveShellProfileCommand(
            props.shellProfiles?.() ?? [],
            run.shellProfileId,
          );
          if (tileId === null) return;
          if (resolved.ok) m.newTab(tileId, resolved.command);
          else console.error(`[layout] ${resolved.error}`);
          return;
        }
        case "board":
          m.switchWorkspace(run.workspaceId);
          m.switchBoard(run.boardId);
          return;
        case "workspace":
          m.switchWorkspace(run.workspaceId);
          return;
        case "template":
          openTemplate(run.templateId);
          return;
      }
    }, 0);
  };
  const templateDialog = signal<OpenTemplate | null>(null);
  const openTemplate = (id: string) => {
    const handle = props.config?.resolved().commandTemplates;
    if (!handle) return;
    const m = props.app.manager;
    const tileId = m.getFocusedTileId();
    const tabId = tileId === null ? null : m.getActiveTabId(tileId);
    templateDialog.set({ id, tabId, template: null });
    handle.prepare(id, commandTemplateContextOf(m, tabId)).then(
      (template) => {
        const current = templateDialog();
        if (current?.id !== id) return;
        if (template === null) templateDialog.set(null);
        else templateDialog.set({ ...current, template });
      },
      (err: unknown) => {
        console.error(`[commandTemplates] ${id}の選択肢を作れませんでした: ${String(err)}`);
        templateDialog.set(null);
      },
    );
  };
  const closeTemplate = () => {
    if (templateDialog() === null) return;
    templateDialog.set(null);
    refocus();
  };
  // 手で貼り付けたときと同じ経路で入れ、シェルのブラケットペーストに囲ませる。
  // 実行のEnterは囲みの外から別に送る
  const submitTemplate = (values: Record<string, string>, action: CommandTemplateAction) => {
    const current = templateDialog();
    const handle = props.config?.resolved().commandTemplates;
    if (!current || !handle) return;
    const result = handle.submit(current.id, values);
    if (!result.ok) {
      console.error(`[commandTemplates] ${current.id}: ${result.error}`);
      return;
    }
    closeTemplate();
    if (action === "copy") {
      void Clipboard.writeText(result.text);
      return;
    }
    if (current.tabId === null) return;
    props.app.manager.handlePaste(current.tabId, result.text);
    if (action === "run") props.app.manager.handleInput(current.tabId, "\r");
  };
  const sidebarActions: SidebarActions = {
    renameBoard: (id, current) => renaming.set({ kind: "board", id, name: current }),
    renameWorkspace: (id, current) => renaming.set({ kind: "workspace", id, name: current }),
    closeBoard: (id, label) =>
      void confirmThen(
        `Board「${label}」を削除しますか？`,
        "実行中のプロセスは強制終了されます。",
        () => props.app.manager.closeBoard(id),
      ),
    closeWorkspace: (id, label) =>
      void confirmThen(
        `ワークスペース「${label}」を削除しますか？`,
        "中のBoardごと閉じられ、実行中のプロセスは強制終了されます。",
        () => props.app.manager.closeWorkspace(id),
      ),
  };
  return (
    <View class="flex-1 flex-row">
      <If when={props.config && (props.sidebarVisible?.() ?? false) ? props.config : null}>
        {(config) => (
          <Sidebar
            app={props.app}
            config={config()}
            view={() => props.sidebarView?.() ?? WORKSPACES_VIEW_ID}
            onSelectView={(id) => props.onSelectSidebarView?.(id)}
            actions={sidebarActions}
            toolbar={props.sidebarToolbar}
          />
        )}
      </If>
      <View class="flex-1" style={{ padding: tileProps.look().tileGap }}>
        <Each of={pending()} key={(entry) => entry.boardId}>
          {(entry) => (
            <View
              class="absolute inset-0 opacity-0"
              style={{ pointerEvents: "none", padding: tileProps.look().tileGap }}
            >
              <NodeView {...tileProps} node={entry().layout} pending={entry().pendingTabIds} />
            </View>
          )}
        </Each>
        <Each of={[tree()]}>
          {(node) => <If when={node()}>{(n) => <NodeView {...tileProps} node={n()} />}</If>}
        </Each>
        <PopupView
          app={props.app}
          fontSize={props.fontSize}
          lineHeight={props.lineHeight}
          fontFamily={props.fontFamily}
          holdInput={props.holdInput}
          onHeldKey={props.onHeldKey}
          refocusing={refocusing}
          onRefocus={refocus}
          toolbarMode={() => tileProps.look().popupToolbar}
        />
      </View>
      <If when={props.commandPalette?.open() ?? false}>
        {() => (
          <CommandPalette items={paletteItems} onSelect={runPaletteItem} onDismiss={closePalette} />
        )}
      </If>
      <If when={templateDialog() !== null}>
        {() => (
          <CommandTemplateDialog
            template={() => templateDialog()?.template ?? null}
            modKeyLabel={hostPlatform() === "darwin" ? "Cmd" : "Ctrl"}
            onSubmit={submitTemplate}
            onCancel={closeTemplate}
          />
        )}
      </If>
      <If when={renaming()}>
        {(target) => (
          <Dialog
            animation="none"
            class="w-80 gap-2 rounded-lg border border-border bg-popover p-4 shadow-lg"
            backdropClass="bg-background/40"
            accessibilityLabel={RENAME_TITLES[target().kind]}
            onOpenChange={(e) => {
              if (!e.open) closeRename(false);
            }}
          >
            <Text class="text-sm text-popover-foreground">{RENAME_TITLES[target().kind]}</Text>
            <Text class="text-xs text-muted-foreground">
              空のまま確定すると既定の名前へ戻ります。
            </Text>
            <Input
              testID={`rename-${target().kind}-input`}
              class="h-8 rounded-md border border-input px-2 text-sm text-foreground"
              defaultValue={target().name}
              autoFocus
              selectTextOnFocus
              onChange={(e) => renaming.set({ ...target(), name: e.value })}
              onSubmit={() => closeRename(true)}
            />
          </Dialog>
        )}
      </If>
    </View>
  );
}
