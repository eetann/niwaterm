// アクティブなBoardのタイルを描く。分割は比率どおりに並べ、タイルにはタブバーと、
// アクティブなタブの端末を置く。

import {
  defaultAppearance,
  type KeybindAction,
  type ResolvedAppearanceConfig,
  type ShellProfile,
} from "@niwaterm/config";
import {
  AnimatedValue,
  computed,
  effect,
  LayoutAnimation,
  type Point,
  signal,
  untracked,
  View,
} from "nsh";
import { TerminalPane } from "niwaterm-native";
import {
  applyAndBindStartupLayout,
  type ApplyAndBindStartupLayoutInput,
  type ApplyAndBindStartupLayoutResult,
} from "../../../packages/core/board-startup";
import type { LayoutListEntry } from "../../../packages/core/layout-presets";
import { shortcutLabelForAction } from "../../../packages/core/shortcut-label";
import { tileFrameInsets } from "../../../packages/core/tile-corner";
import { splitForDropZone } from "../../../packages/core/tile-drop-zone";
import type { TabId, TileLeaf, TileNode } from "../../../packages/core/tile-layout";
import { createPointMemo, createTabDrag } from "./tab-drop";
import type { AppState } from "./app-state";
import { type UiRequest, useBoardDialogs } from "./BoardDialogs";
import { PopupView } from "./PopupView";
import { ratioAtDivider, type SplitDivider, splitDividers, tileRects } from "./tile-rects";
import { createPanWatcher } from "../ui/pointer-drag";
import { Sidebar, type SidebarActions, WORKSPACES_VIEW_ID } from "./Sidebar";
import { TabBar } from "./TabBar";
import { TerminalMenu } from "./TerminalMenu";
import { inCopyMode, inCopyModeSearch, TerminalBadges } from "../ui/copy-mode-badge";
import { copiedNotice, copyToClipboard } from "../terminal/clipboard";
import { HintLabel, hintActive } from "../ui/hint-mode";
import { HoverButtons } from "../ui/hover-buttons";
import { NoBoard } from "../ui/no-board";
import {
  BrowserLayer,
  BrowserSlot,
  createBrowserLayerState,
  type BrowserLayerState,
} from "../browser/BrowserLayer";
import type { BrowserKeySink } from "../browser/BrowserTab";
import type { AppConfig } from "../config/app-config";
import { createLayoutSource } from "../config/project-config";
import { paneLinksOf } from "../terminal/links";
import { handleSelectionEnd, type SelectionEndHost } from "../terminal/select-actions";
import { SIDEBAR_TOOLBAR_HEIGHT, type SidebarToolbarProps } from "../ui/sidebar-toolbar";

interface BoardViewProps {
  app: AppState;
  /** このBoardを描くOSウィンドウ（WindowManagerのid）。コピー完了バッジを出す先の判定に使う */
  windowId?: string;
  /** ブラウザタブのページで押されたprefixと2打目の受け口 */
  browserKeys?: BrowserKeySink;
  fontSize: () => number | null;
  lineHeight: () => number | null;
  /** CSSのfont-familyの並び。省略時はOSの等幅フォント */
  fontFamily?: () => string | null;
  /** prefixキーの後の2打目を待つ間。フォーカス中の端末は打った文字を送らない */
  holdInput: () => boolean;
  /** `holdInput`のあいだに文字・キーが打たれた。`text`は確定した文字（文字を伴わないキーはnull） */
  onHeldKey: (text: string | null) => void;
  /** 設定。ブラウザタブ（カスタムビュー）を描くのに使う。省略時はブラウザタブを描かない */
  config?: AppConfig;
  /**
   * レイアウトのプリセットを今すぐ適用し、起動時レイアウトにも紐づける（サーバーのモデルへ頼む）。
   * 省略時は手元のモデルへ適用する
   */
  applyStartupLayout?: (
    input: ApplyAndBindStartupLayoutInput,
  ) => Promise<ApplyAndBindStartupLayoutResult>;
  /** 新しいタブのシェルの選択肢。省略時は既定のシェルだけ */
  shellProfiles?: () => ShellProfile[];
  /** サイドバーを出すか。省略時は出さない */
  sidebarVisible?: () => boolean;
  /** サイドバーに出すビュー（`workspaces`かcustomViewのid） */
  sidebarView?: () => string;
  /** サイドバーの幅。省略時は既定の幅で、境目をドラッグしても変わらない */
  sidebarWidth?: () => number;
  onResizeSidebar?: (width: number) => void;
  /** サイドバーで折りたたんだワークスペースのid */
  sidebarCollapsed?: () => ReadonlySet<string>;
  onToggleSidebarCollapsed?: (workspaceId: string) => void;
  onSelectSidebarView?: (viewId: string) => void;
  /** サイドバー上端のツールバー。省略時は出さない */
  sidebarToolbar?: SidebarToolbarProps;
  /**
   * Boardの外（ステータスバーなど）から端末へ入力を戻させる合図。値が変わるたびに戻す。
   * ステータスバーのUI部品のメニューを閉じた後などに増やす
   */
  refocusRequest?: () => number;
  /** パレットで選ばれたキーバインドのアクションを行う */
  runAction?: (action: Exclude<KeybindAction, "command-palette">) => void;
  /** このウィンドウに開くよう頼まれたダイアログ。開いたら`onUiRequestTaken`を呼ぶ */
  uiRequest?: () => UiRequest | null;
  onUiRequestTaken?: () => void;
}

/** BoardViewの中の部品へ配るもの */
interface TileProps extends BoardViewProps {
  /** ブラウザタブのWebViewを置く層。タイルは表示する場所を知らせるだけ */
  browserLayer: BrowserLayerState;
  onRename(tabId: TabId, current: string): void;
  /** フォーカス中のタイルの端末へ入力を戻す */
  onRefocus(): void;
  /** 端末へ入力を戻している最中。いったんfalseにしてから戻すため */
  refocusing: () => boolean;
  /** ポップアップを出している間。タイルの端末は入力を受けない */
  popupVisible: () => boolean;
  /** 設定の見た目。設定が無ければ既定値 */
  look: () => ResolvedAppearanceConfig;
  /** 境目（タイルの分割・サイドバーの幅）をドラッグしている間。端末の大きさの変更を離すまで溜める */
  layoutDragging: () => boolean;
  onLayoutDraggingChange(dragging: boolean): void;
  /** タブをドラッグし始めた（TabBarの`onTabDragStart`に、元のタイルを添えたもの）。省略時はドラッグできない */
  onTabDragStart?(
    fromTileId: string,
    tabId: TabId,
    origin: Point,
    dx: AnimatedValue,
    dy: AnimatedValue,
  ): void;
  onTabDragEnd?(fromTileId: string, tabId: TabId, translation: Point | null): void;
}

/** タイルの枠の太さと内側の余白 */
function frameInsetsOf(look: ResolvedAppearanceConfig, focused: boolean) {
  return tileFrameInsets(look.tileBorderRadius, look.focusedTileBorderWidth, focused);
}

/** タイルの枠。角の丸み・枠の太さと、角が枠へ食い込まない内側の余白、設定の影を付ける */
function tileFrameStyle(look: ResolvedAppearanceConfig, focused: boolean) {
  const { borderWidth, padding } = frameInsetsOf(look, focused);
  return {
    borderRadius: look.tileBorderRadius,
    borderWidth,
    padding,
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

/** タブバーの高さ(pt)。TabBarのh-8 */
const TAB_BAR_HEIGHT = 32;

function findLeaf(node: TileNode, tileId: string): TileLeaf | null {
  if (node.kind === "leaf") return node.id === tileId ? node : null;
  return findLeaf(node.first, tileId) ?? findLeaf(node.second, tileId);
}

function selectionHostOf(app: AppState): SelectionEndHost {
  return {
    writeClipboard: copyToClipboard,
    enterCopyMode: (tabId, selection) => app.manager.enterCopyMode(tabId, selection),
  };
}

function TileView(props: TileProps & { tile: TileLeaf }) {
  const { app, tile } = props;
  const tabId: TabId = tile.activeTabId;
  const focused = computed(() => app.view().focusedTileId === tile.id);
  // セッションが起動したら（番号が変わったら）端末の部品を作り直す
  const sessionKey = computed(() => app.view().sessionIds[tabId] ?? 0);
  const browserActive = () => app.view().browserUrls[tabId] !== undefined;
  // 端末はキーをPTYへ直接書くので、終了したタブではキーを止めてアプリへ回し、タブを閉じさせる
  const exited = () => app.view().exitedTabIds.includes(tabId);
  // 背面のタブは描かないが、PTYの起動を待っているものには前面のタブと同じ大きさを配って起動させる
  const applySize = (cols: number, rows: number, cellWidth: number, cellHeight: number) => {
    app.manager.handleResize(tabId, cols, rows, cellWidth, cellHeight);
    for (const other of tile.tabIds) {
      if (other === tabId || app.view().sessionIds[other] !== null) continue;
      app.manager.handleResize(other, cols, rows, cellWidth, cellHeight);
    }
  };
  // 境目のドラッグ中はフレームごとに大きさが変わる。そのたびにPTYへ送るとシェルがプロンプトを描き直し続けるので、
  // 離したときの大きさだけを送る
  const held: { size: [number, number, number, number] | null } = { size: null };
  const resize = (cols: number, rows: number, cellWidth: number, cellHeight: number) => {
    if (untracked(props.layoutDragging)) {
      held.size = [cols, rows, cellWidth, cellHeight];
      return;
    }
    applySize(cols, rows, cellWidth, cellHeight);
  };
  effect(() => {
    if (props.layoutDragging()) return;
    const size = held.size;
    if (!size) return;
    held.size = null;
    applySize(...size);
  });
  const overlaid = () => isTabBarOverlaid(props.look(), tile.tabIds.length, browserActive());
  // 呼び出しの帯とバーのどちらかにマウスがあれば出す（帯だけだと、バーへ手を伸ばした瞬間に引っ込む）
  const edgeHovered = signal(false);
  const barHovered = signal(false);
  const revealed = () => edgeHovered() || barHovered();
  const inset = () => frameInsetsOf(props.look(), focused()).padding;
  const tabBar = (overlay = false) => (
    <TabBar
      app={app}
      overlay={overlay}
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
      newBrowserTabShortcut={() => {
        const keybindings = props.config?.resolved().keybindings;
        return keybindings ? shortcutLabelForAction(keybindings, "new-browser-tab") : undefined;
      }}
      shortcutFor={(action) => {
        const keybindings = props.config?.resolved().keybindings;
        return keybindings ? shortcutLabelForAction(keybindings, action) : undefined;
      }}
      onRename={(tabId, current) => props.onRename(tabId, current)}
      onRefocus={() => props.onRefocus()}
      onTabDragStart={
        props.onTabDragStart
          ? (tabId, origin, dx, dy) => props.onTabDragStart?.(tile.id, tabId, origin, dx, dy)
          : undefined
      }
      onTabDragEnd={(tabId, translation) => props.onTabDragEnd?.(tile.id, tabId, translation)}
    />
  );
  return (
    <View
      class={
        focused() ? "flex-1 overflow-hidden border-primary" : "flex-1 overflow-hidden border-border"
      }
      style={tileFrameStyle(props.look(), focused())}
    >
      <If when={!overlaid()}>{() => tabBar()}</If>
      <View class="flex-1">
        <Each of={[sessionKey()]}>
          {(id) => {
            const scrolled = signal(false);
            const composing = signal("");
            const links = paneLinksOf(app.manager, props.config, tabId);
            return (
              <>
                <TerminalMenu
                  app={app}
                  config={props.config}
                  tabId={() => tile.activeTabId}
                  sessionId={() => (id() === 0 ? null : id())}
                  onClose={() => props.onRefocus()}
                >
                  <TerminalPane
                    session={id() === 0 ? null : id()}
                    fontSize={props.fontSize()}
                    lineHeight={props.lineHeight()}
                    fontFamily={props.fontFamily?.() ?? null}
                    // 背景画像はウィンドウの地に敷くので、端末の既定の地は塗らずに見せる
                    backgroundOpacity={
                      props.look().backgroundImage === "none" ? props.look().backgroundOpacity : 0
                    }
                    focus={
                      focused() && !props.refocusing() && !props.popupVisible() && !browserActive()
                    }
                    // コピーモード中は打った文字をシェルへ送らず、コピーモードのキーに回す
                    holdInput={props.holdInput() || inCopyMode(id()) || hintActive() || exited()}
                    composeOutside={inCopyModeSearch(id())}
                    onCompositionChange={(e) => composing.set(e.text)}
                    onHeldKey={(e) => {
                      // prefixの2打目待ち・コピーモード・ヒントのキーを先に通す
                      if (exited() && !props.holdInput() && !inCopyMode(id()) && !hintActive()) {
                        app.manager.handleInput(tabId, e.text ?? "");
                      } else props.onHeldKey(e.text);
                    }}
                    onResize={(e) => resize(e.cols, e.rows, e.cellWidth, e.cellHeight)}
                    onFocus={() => {
                      if (app.manager.getFocusedTileId() !== tile.id)
                        app.manager.focusTile(tile.id);
                    }}
                    onSelectionEnd={() => {
                      const mouse = props.config?.resolved().mouse;
                      if (mouse && id() !== 0) {
                        handleSelectionEnd(mouse, selectionHostOf(app), tabId, id());
                      }
                    }}
                    onScrollChange={(e) => scrolled.set(e.scrolled)}
                    linkModifier={links.modifier()}
                    linkHighlight={links.highlight()}
                    onLinkHover={links.onLinkHover}
                    onLinkLeave={links.onLinkLeave}
                    onLinkClick={links.onLinkClick}
                  />
                </TerminalMenu>
                <TerminalBadges
                  sessionId={id}
                  scrolled={scrolled}
                  composition={composing}
                  // ポップアップを出している間は、操作しているのはポップアップの端末
                  showCopied={() =>
                    copiedNotice()?.windowId === (props.windowId ?? null) &&
                    focused() &&
                    !props.popupVisible()
                  }
                />
                <If when={browserActive() ? undefined : props.config}>
                  {(config) => (
                    <HoverButtons
                      app={app}
                      config={config()}
                      tabId={() => tile.activeTabId}
                      onClose={() => props.onRefocus()}
                    />
                  )}
                </If>
                <HintLabel id={`tile:${tile.id}`} center />
              </>
            );
          }}
        </Each>
        <If when={browserActive()}>
          {() => <BrowserSlot app={app} layer={props.browserLayer} tabId={tabId} />}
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
            {tabBar(true)}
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
    <View class="flex-1 overflow-hidden border-border" style={tileFrameStyle(props.look(), false)}>
      {/* タブバーと同じ高さを空け、端末の部分の大きさを表示中のタイルと揃える */}
      <If when={!overlaid()}>{() => <View class="h-8" />}</If>
      <TerminalPane
        session={null}
        fontSize={props.fontSize()}
        lineHeight={props.lineHeight()}
        fontFamily={props.fontFamily?.() ?? null}
        focus={false}
        holdInput={false}
        composeOutside={false}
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

/** 境目のドラッグで狭められるタイルの最小の幅・高さ(pt) */
const MIN_TILE_SIZE = 80;

/** 境目をつかめる太さ(pt)。タイルの間の隙間より細いときも、これだけはつかめるようにする */
const DIVIDER_HIT = 6;

/** 分割の境目。ドラッグしている間も比率を変えて、タイルの大きさを追従させる */
function DividerHandle(props: {
  app: AppState;
  divider: () => SplitDivider;
  gap: () => number;
  onResizingChange: (resizing: boolean) => void;
}) {
  const drag = new AnimatedValue(0);
  const watcher = createPanWatcher();
  // つかんだときの境目。動かしている間に変わる自分の位置ではなく、ここから測る
  const grabbed = signal<SplitDivider | null>(null);
  const row = () => props.divider().direction === "row";
  const hit = () => Math.max(props.gap(), DIVIDER_HIT);
  const resizeTo = (from: SplitDivider, delta: number) => {
    const gap = props.gap();
    const total = from.length - gap;
    if (total <= 0) return;
    const min = Math.min(0.5, MIN_TILE_SIZE / total);
    const ratio = ratioAtDivider(from, from.position + delta, gap);
    props.app.manager.resizeSplit(from.splitId, Math.min(1 - min, Math.max(min, ratio)));
  };
  return (
    <View
      testID="tile-divider"
      class="absolute"
      style={(() => {
        const d = props.divider();
        const across = { [row() ? "top" : "left"]: d.crossStart };
        const size = row()
          ? { left: d.position - hit() / 2, width: hit(), height: d.crossLength }
          : { top: d.position - hit() / 2, height: hit(), width: d.crossLength };
        return { ...across, ...size, cursor: row() ? "col-resize" : "row-resize" };
      })()}
      pan={row() ? { x: drag } : { y: drag }}
      onPanStart={() => {
        const from = props.divider();
        grabbed.set(from);
        props.onResizingChange(true);
        watcher.start(drag, (delta) => resizeTo(from, delta));
      }}
      onPanEnd={(e) => {
        watcher.stop();
        const from = untracked(grabbed);
        grabbed.set(null);
        drag.set(0);
        props.onResizingChange(false);
        // 読み取りが追いつかなかった最後の移動を、離した位置で合わせる
        if (from && !e.cancelled) resizeTo(from, row() ? e.translation.x : e.translation.y);
      }}
    />
  );
}

/** タイルが分割・ズーム・閉じるときに、位置と大きさを動かす時間(ms) */
const TILE_ANIMATION_MS = 180;

/** 前に描いた木の形の控え。`swap`で新しい形に置き換え、前の形を返す */
function createShapeMemo() {
  let last: string | null = null;
  return {
    swap(next: string): string | null {
      const previous = last;
      last = next;
      return previous;
    },
  };
}

/** 木の形（分割の向き・比率とタイルのid）。タブの切り替えでは変わらない */
function shapeOf(node: TileNode | null): string {
  if (!node) return "";
  if (node.kind === "leaf") return node.id;
  return `(${node.direction}:${node.ratio}:${shapeOf(node.first)},${shapeOf(node.second)})`;
}

/**
 * タイルを、木の入れ子ではなく平らに、idごとに置いたまま並べる。木が変わってもタイルのビューを
 * 作り直さず位置と大きさだけを変えるので、appearance.tileAnimationのときはnshのレイアウトの
 * アニメーションで動かせる（新しく出る・消えるタイルは不透明度で出し入れする）。
 * タイルの中身（タブの並び・前面のタブ）が変わったタイルだけは作り直す
 */
function TileArea(props: TileProps & { tree: () => TileNode | null }) {
  const size = signal({ width: 0, height: 0 });
  // アニメーションの指定は、タイルの位置を書き換えるより先に済ませる。後から指定すると、新しく出る
  // タイルにしか効かず、元からあるタイルは新しい位置へ飛ぶ。位置はここから読まれるので、ここで指定する
  const shown = createShapeMemo();
  const configureAnimation = (tree: TileNode) => {
    const current = shapeOf(tree);
    const previous = shown.swap(current);
    const animate =
      previous !== null &&
      previous !== current &&
      untracked(props.look).tileAnimation &&
      !untracked(props.layoutDragging);
    if (animate) {
      LayoutAnimation.configureNext(
        LayoutAnimation.create(TILE_ANIMATION_MS, "easeInEaseOut", "opacity"),
      );
    }
  };
  const rects = computed(() => {
    const tree = props.tree();
    const { width, height } = size();
    if (!tree || width <= 0 || height <= 0) return [];
    configureAnimation(tree);
    return tileRects(tree, width, height, props.look().tileGap);
  });
  const leaves = computed(() => rects().map((r) => r.leaf), {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  const dividers = computed(
    () => {
      const tree = props.tree();
      const { width, height } = size();
      if (!tree || width <= 0 || height <= 0) return [];
      return splitDividers(tree, width, height, props.look().tileGap);
    },
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  // タイル領域の画面上の左上。panは押した位置を画面の座標で知らせるので、タイル領域の座標へ直すのに使う。
  // ドラッグの前にマウスはタブ（タイル領域の中）の上を通るので、そのときの移動から求めておく
  const areaOrigin = createPointMemo();
  const tabDrag = createTabDrag({
    rects,
    tabBarHeight: (rect) => {
      const look = untracked(props.look);
      const browser = untracked(props.app.view).browserUrls[rect.leaf.activeTabId] !== undefined;
      if (isTabBarOverlaid(look, rect.leaf.tabIds.length, browser)) return 0;
      const { borderWidth, padding } = frameInsetsOf(look, false);
      return borderWidth + padding + TAB_BAR_HEIGHT;
    },
    areaOrigin: () => areaOrigin.get(),
    onDrop: (fromTileId, tabId, target) => {
      const split = splitForDropZone(target.zone);
      const manager = props.app.manager;
      if (split) {
        manager.moveTabToSplit(
          fromTileId,
          tabId,
          target.tileId,
          split.orientation,
          split.placement,
        );
      } else if (fromTileId !== target.tileId) {
        manager.moveTab(fromTileId, tabId, target.tileId);
      }
      props.onRefocus();
    },
  });
  return (
    <View
      class="flex-1"
      onLayout={(e) => size.set({ width: e.bounds.size.width, height: e.bounds.size.height })}
      onMouseMove={(e) =>
        areaOrigin.set(e.pagePosition.x - e.position.x, e.pagePosition.y - e.position.y)
      }
    >
      <Each of={leaves()} key={(leaf) => JSON.stringify(leaf)}>
        {(leaf) => {
          const rect = () => rects().find((r) => r.leaf.id === leaf().id);
          return (
            <View
              class="absolute"
              style={(() => {
                const r = rect();
                return r
                  ? { left: r.x, top: r.y, width: r.width, height: r.height }
                  : { left: 0, top: 0, width: 0, height: 0 };
              })()}
            >
              <TileView
                {...props}
                tile={leaf()}
                onTabDragStart={(_from, _tabId, origin, dx, dy) => tabDrag.start(origin, dx, dy)}
                onTabDragEnd={(from, tabId, translation) => tabDrag.end(from, tabId, translation)}
              />
            </View>
          );
        }}
      </Each>
      <Each of={dividers()} key={(d) => d.splitId}>
        {(divider) => (
          <DividerHandle
            app={props.app}
            divider={divider}
            gap={() => props.look().tileGap}
            onResizingChange={(value) => props.onLayoutDraggingChange(value)}
          />
        )}
      </Each>
      <If when={tabDrag.target()}>
        {(target) => (
          <View
            testID="tab-drop-highlight"
            class="absolute rounded-md border-2 border-primary bg-primary/20"
            style={{
              left: target().highlight.x,
              top: target().highlight.y,
              width: target().highlight.width,
              height: target().highlight.height,
              pointerEvents: "none",
            }}
          />
        )}
      </If>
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
  // 端末の入力欄はfocusがfalseからtrueになったときにフォーカスを取るので、いったん外してから戻す
  const refocusing = signal(false);
  const refocus = () => {
    refocusing.set(true);
    setTimeout(() => refocusing.set(false), 0);
  };
  effect(() => {
    if ((props.refocusRequest?.() ?? 0) > 0) untracked(refocus);
  });
  const dialogs = useBoardDialogs({
    app: props.app,
    config: props.config,
    shellProfiles: props.shellProfiles,
    refocus,
    runAction: props.runAction,
  });
  /** 確認ダイアログで確かめてから`action`を行う */
  const confirmThen = async (
    title: string,
    description: string,
    action: () => void,
    okLabel = "削除",
  ): Promise<void> => {
    const checked = await dialogs.confirm({ title, description, okLabel, danger: true });
    if (checked) action();
  };
  const browserLayer = createBrowserLayerState();
  // 境目をドラッグしている間は比率・幅がフレームごとに変わるので、アニメーションさせず、端末の大きさの変更も溜める
  const layoutDragging = signal(false);
  const tileProps: TileProps = {
    ...props,
    onRename: (tabId) => dialogs.open({ kind: "rename", target: "tab", id: tabId }),
    onRefocus: refocus,
    refocusing,
    browserLayer,
    popupVisible: () => props.app.view().popup?.visible === true,
    look: () => props.config?.resolved().appearance ?? defaultAppearance,
    layoutDragging,
    onLayoutDraggingChange: (value) => layoutDragging.set(value),
  };
  effect(() => {
    const request = props.uiRequest?.();
    if (!request) return;
    untracked(() => {
      dialogs.open(request);
      props.onUiRequestTaken?.();
    });
  });
  // プロジェクトローカルのプリセットは、起動時レイアウトへ紐づけると以後の起動のたびにそのリポジトリの
  // .niwaterm/config.tsが評価され、commandが実行される。CLIはtrustと破壊的操作を2回に分けて聞くが、
  // GUIでモーダルを2枚続けるより1枚へまとめた方が読み飛ばされにくい
  const showLayoutError = (name: string, projectRoot: string | null, error: string) =>
    void dialogs.confirm({
      title: `レイアウト「${name}」を開けません`,
      description: `${projectRoot ? `${projectRoot}/.niwaterm/config.ts` : "niwaterm.config.ts"}のプリセットに誤りがあります: ${error}`,
      alert: true,
    });
  const confirmApplyLayout = async (boardId: string, label: string, entry: LayoutListEntry) => {
    if (entry.error !== undefined) {
      showLayoutError(entry.name, entry.projectRoot, entry.error);
      return;
    }
    const destructive = `${label}の既存タブ・プロセスはすべて閉じられます。次回の起動時もこのプリセットで組み直します。`;
    const description = entry.projectRoot
      ? `${destructive}このプリセットは ${entry.projectRoot}/.niwaterm/config.ts で定義されているため、起動のたびにこのファイルが評価され、プリセットのcommandが実行されます。信頼できるリポジトリでのみ許可してください。`
      : destructive;
    await confirmThen(
      `レイアウト「${entry.name}」を適用しますか？`,
      description,
      () => {
        const cwd = props.app.manager.getBoardFocusedCwd(boardId);
        // trustは同意を取ったときだけ付ける。一覧ではグローバル由来だったのに適用時にプロジェクト
        // ローカルと解決された食い違いを、コア側のゲートで弾かせるため
        const input: ApplyAndBindStartupLayoutInput = {
          boardId,
          preset: entry.name,
          ...(cwd !== undefined ? { cwd } : {}),
          ...(entry.projectRoot ? { trust: true } : {}),
        };
        const m = props.app.local;
        const applying = props.applyStartupLayout
          ? props.applyStartupLayout(input)
          : m !== null
            ? applyAndBindStartupLayout(
                m,
                props.shellProfiles?.() ?? [],
                createLayoutSource(props.config?.resolved().layouts ?? {}),
                input,
              )
            : Promise.resolve<ApplyAndBindStartupLayoutResult>({
                ok: false,
                error: "レイアウトを適用する先がありません",
              });
        applying.then(
          (result) => {
            if (!result.ok) showLayoutError(entry.name, entry.projectRoot, result.error);
          },
          (err: unknown) => showLayoutError(entry.name, entry.projectRoot, String(err)),
        );
      },
      entry.projectRoot ? "信頼して適用" : "適用",
    );
  };
  const noBoard = () => {
    const v = props.app.view();
    return v.workspaces.find((w) => w.workspaceId === v.activeWorkspaceId)?.boards.length === 0;
  };
  const newBoardShortcut = () => {
    const keybindings = props.config?.resolved().keybindings;
    return keybindings ? shortcutLabelForAction(keybindings, "new-board") : undefined;
  };
  const controlsOverBoard = () => {
    const toolbar = props.sidebarToolbar;
    if (!toolbar?.windowDrag()) return false;
    return toolbar.controlsInset() > 0 && !(props.sidebarVisible?.() ?? false);
  };
  const sidebarActions: SidebarActions = {
    renameBoard: (id) => dialogs.open({ kind: "rename", target: "board", id }),
    renameWorkspace: (id) => dialogs.open({ kind: "rename", target: "workspace", id }),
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
    setBoardWorktree: (boardId) => dialogs.open({ kind: "setBoardWorktree", boardId }),
    removeBoardWorktree: (boardId, worktreePath) =>
      dialogs.open({ kind: "removeBoardWorktree", boardId, worktreePath }),
    applyBoardLayout: (boardId, label, entry) => void confirmApplyLayout(boardId, label, entry),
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
            width={props.sidebarWidth}
            onResize={props.onResizeSidebar}
            collapsed={props.sidebarCollapsed}
            onToggleCollapsed={props.onToggleSidebarCollapsed}
            onResizingChange={(value) => layoutDragging.set(value)}
            browserKeys={props.browserKeys}
          />
        )}
      </If>
      <View class="flex-1">
        {/* サイドバーを閉じたmacOSでタイトルバーを隠すと、ウィンドウ操作ボタンが左上のタイルへ重なる。
            サイドバーのツールバーと同じ高さの帯を置いてボタンの場所を空け、帯はウィンドウを動かす取っ手にする */}
        <If when={controlsOverBoard()}>
          {() => (
            <View
              testID="window-controls-strip"
              class="border-b border-sidebar-border bg-chrome"
              style={{ height: SIDEBAR_TOOLBAR_HEIGHT }}
              desktop={{ windowDrag: true }}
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
          <TileArea {...tileProps} tree={tree} />
          <If when={noBoard()}>
            {() => (
              <View class="absolute inset-0">
                <NoBoard
                  newBoardShortcut={newBoardShortcut()}
                  onNewBoard={() => {
                    props.app.manager.newBoard(props.app.view().activeWorkspaceId);
                    refocus();
                  }}
                />
              </View>
            )}
          </If>
          <If when={props.config}>
            {(config) => (
              <BrowserLayer
                app={props.app}
                config={config()}
                layer={browserLayer}
                keys={props.browserKeys}
              />
            )}
          </If>
          <PopupView
            app={props.app}
            config={props.config}
            fontSize={props.fontSize}
            lineHeight={props.lineHeight}
            fontFamily={props.fontFamily}
            holdInput={props.holdInput}
            onHeldKey={props.onHeldKey}
            refocusing={refocusing}
            onRefocus={refocus}
            toolbarMode={() => tileProps.look().popupToolbar}
            windowId={props.windowId}
            onSelectionEnd={(tabId, sessionId) => {
              const mouse = props.config?.resolved().mouse;
              if (mouse) handleSelectionEnd(mouse, selectionHostOf(props.app), tabId, sessionId);
            }}
          />
        </View>
      </View>
      <dialogs.View />
    </View>
  );
}
