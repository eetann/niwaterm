import "./index.css";
import Electrobun, { Electroview, type WebviewTagElement } from "electrobun/view";
import {
  compileKeybindings,
  defaultAppearance,
  defaultKeybindings,
  defaultMouseConfig,
  defaultSidebarConfig,
  type KeybindAction,
  type KeybindingsConfig,
  type ResolvedAppearanceConfig,
  type ResolvedBoardPhase,
  type ResolvedCommandTemplateConfig,
  type ResolvedCustomViewConfig,
  type HoverButtonPosition,
  type ResolvedHoverButtonConfig,
  type ResolvedLinkConfig,
  type ResolvedMouseConfig,
  type ResolvedSidebarBoardStatusItem,
  type ResolvedSidebarToolbarConfig,
  type ResolvedStatusBarConfig,
  resolveBoardPhase,
  type ShellProfile,
  type StatusBarValue,
  type TabBarMode,
  type TitleBarMode,
  WORKSPACES_VIEW_ID,
} from "@niwaterm/config";
import { createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { NiwaRPC } from "../bun/index";
import type { CursorShape, MouseAction, MouseButton, MouseShape } from "../core/terminal-session";
import type { CopyModeInitialSelection } from "../core/copy-mode";
import type { CopyModeRenderState } from "../core/terminal-session";
import {
  applyKittyGraphics,
  clearKittyGraphics,
  pruneKittyImages,
  storeKittyImages,
} from "./kitty-images";
import type { ConfigSummary } from "../core/config-summary";
import type { LayoutListEntry } from "../core/layout-presets";
import type { PopupRenderState } from "../core/popup";
import type { TabRenderState } from "../core/workspace";
import {
  findNode,
  listLeaves,
  nextTabId,
  type TabId,
  type TileId,
  type TileNode,
  type TileSplit,
} from "../core/tile-layout";
import type {
  AppRenderState,
  BoardId,
  PendingSpawnLayout,
  WorkspaceId,
  WorkspaceListEntry,
} from "../core/workspace-manager";
import { measureHiddenTiles } from "./hidden-board-measure";
import { DOM_READY_PROBE_CODE, isDomReadyProbeLoaded } from "./browser-dom-ready-probe";
import { collectBrowserTabIds, nextLayerRect, type LayerRect } from "../core/browser-webview-layer";
import {
  type CollapsedSplit,
  findCollapsedSplit,
  keepCollapsedSplit,
} from "../core/tile-close-transition";
import { buildExecBrowserJsScript } from "./browser-js-bridge";
import { buildBrowserKeyForwardScript, parseBrowserKeyForwardMessage } from "./browser-key-forward";
import {
  buildCustomViewBootstrapScript,
  buildCustomViewResolveScript,
  type CustomViewCallResultPayload,
  type CustomViewTheme,
  parseCustomViewCallMessage,
} from "./custom-view-bridge";
import { DRAG_REGION_CLASS } from "./drag-region";
import { createHintMode, type HintTarget } from "./hint-mode";
import { installDomTooltip } from "./dom-tooltip";
import { createHoverButtons } from "./hover-buttons";
import { createStatusBar, type StatusBarMode } from "./status-bar";
import { shouldRecoverImeFocus } from "./ime-focus";
import { keyToBytes } from "../core/key-to-bytes";
import {
  compileLinkRules,
  type CompiledLinkRule,
  findLinkAt,
  type LinkSpan,
} from "../core/link-detect";
import { domMouseButton, mouseModsFromEvent, wheelReport } from "../core/mouse";
import { extractNavigatedUrl } from "../core/navigated-url";
import { normalizeUrl } from "../core/normalize-url";
import { TooltipProvider } from "./components/ui/tooltip";
import { BrowserToolbar } from "./react/browser-toolbar";
import {
  CommandPalette,
  type CommandPaletteBoardItem,
  type CommandPaletteWorkspaceItem,
  type NonPaletteKeybindAction,
} from "./react/command-palette";
import { CommandTemplateDialog } from "./react/command-template-dialog";
import { ConfigDialog } from "./react/config-dialog";
import { NoBoard } from "./react/no-board";
import {
  ConfirmDialog,
  type ConfirmDialogChecked,
  type ConfirmDialogOption,
} from "./react/confirm-dialog";
import { DomTooltip } from "./react/dom-tooltip";
import { PhasePicker } from "./react/phase-picker";
import { PopupToolbar } from "./react/popup-toolbar";
import { PromptDialog } from "./react/prompt-dialog";
import { SelectionMenu, type SelectionMenuUserItem } from "./react/selection-menu";
import { SidebarToolbar } from "./react/sidebar-toolbar";
import { WorkspacePicker, type WorkspacePickerItem } from "./react/workspace-picker";

import { boardLabel, buildSidebarWorkspaceItems, workspaceLabel } from "../core/sidebar-props";
import { SidebarSwitcher, type SidebarSwitcherView } from "./react/sidebar-switcher";
import {
  SidebarWorkspaceList,
  type SidebarApplyLayoutRequest,
} from "./react/sidebar-workspace-list";
import { TAB_DRAG_MIME, TileTabBar, type TabDragPayload } from "./react/tile-tab-bar";
import { isLightBackground } from "../core/theme-mode";
import { tileContentInset } from "../core/tile-corner";
import { syncScrollbarMode } from "./scrollbar-mode";
import { resolveTileDropZone, splitForDropZone, type TileDropZone } from "../core/tile-drop-zone";
import {
  actionToTileCommand,
  copyModeTextFromEvent,
  createKeybindResolver,
  keyboardEventToCopyModeKeys,
  type TileCommand,
} from "../core/tile-keybindings";
import {
  type CellGlyphTransform,
  computeCellGlyphTransform,
  identityCellGlyphTransform,
  isCellGlyphChar,
  isIdentityCellGlyphTransform,
  measureInkExtent,
  shadeAlphaPercent,
} from "../core/cell-glyph";
import { cellAt, type TermCell } from "../core/term-cells";
import { remapSelection, selectionCells, type TextSelectionOffsets } from "../core/term-selection";
import {
  clampPopupGeometry,
  type PopupDragMode,
  type PopupGeometry,
  resolvePopupDrag,
  toPercentGeometry,
} from "../core/popup-geometry";
import { isCellJoiner, isWideChar, splitCells } from "../core/wide-char";
import type { CommandTemplateAction, PreparedCommandTemplate } from "../core/command-template";

const screenEl = document.getElementById("screen") as HTMLDivElement;
const tileTreeEl = document.getElementById("tile-tree") as HTMLDivElement;
const noBoardEl = document.getElementById("no-board") as HTMLDivElement;
const measureEl = document.getElementById("measure") as HTMLSpanElement;
const imeEl = document.getElementById("ime-input") as HTMLTextAreaElement;
const compositionEl = document.getElementById("composition") as HTMLDivElement;
const tileTemplate = document.getElementById("tile-template") as HTMLTemplateElement;
const tabContentTemplate = document.getElementById("tab-content-template") as HTMLTemplateElement;
const sidebarEl = document.getElementById("sidebar") as HTMLElement;
const sidebarDividerEl = document.getElementById("sidebar-divider") as HTMLDivElement;
const sidebarListEl = document.getElementById("sidebar-list") as HTMLDivElement;
const sidebarSwitcherEl = document.getElementById("sidebar-switcher") as HTMLDivElement;
const sidebarCustomViewEl = document.getElementById("sidebar-custom-view") as HTMLDivElement;
const popupEl = document.getElementById("popup") as HTMLDivElement;
const popupBoxEl = document.getElementById("popup-box") as HTMLDivElement;
const popupTermEl = popupBoxEl.querySelector(".term") as HTMLDivElement;
const popupCursorEl = popupBoxEl.querySelector(".cursor") as HTMLDivElement;
const popupCopyOverlayEl = popupBoxEl.querySelector(".copy-overlay") as HTMLDivElement;
const popupCopiedBadgeEl = popupBoxEl.querySelector(".copied-badge") as HTMLDivElement;
const popupToolbarEl = popupBoxEl.querySelector("#popup-toolbar") as HTMLDivElement;
const popupResizeHandleEls = popupBoxEl.querySelectorAll<HTMLDivElement>(".popup-resize-handle");
const sidebarToolbarEl = document.getElementById("sidebar-toolbar") as HTMLDivElement;
const commandPaletteRootEl = document.getElementById("command-palette-root") as HTMLDivElement;
const confirmDialogRootEl = document.getElementById("confirm-dialog-root") as HTMLDivElement;
const promptDialogRootEl = document.getElementById("prompt-dialog-root") as HTMLDivElement;
const commandTemplateDialogRootEl = document.getElementById(
  "command-template-dialog-root",
) as HTMLDivElement;
const configDialogRootEl = document.getElementById("config-dialog-root") as HTMLDivElement;
const workspacePickerRootEl = document.getElementById("workspace-picker-root") as HTMLDivElement;
const phasePickerRootEl = document.getElementById("phase-picker-root") as HTMLDivElement;

const selectionMenuRootEl = document.getElementById("selection-menu-root") as HTMLDivElement;
const domTooltipRootEl = document.getElementById("dom-tooltip-root") as HTMLDivElement;
const hintLayerEl = document.getElementById("hint-layer") as HTMLDivElement;
const browserWebviewLayerEl = document.getElementById("browser-webview-layer") as HTMLDivElement;
const linkHighlightEl = document.getElementById("link-highlight") as HTMLDivElement;

// ---- タイル/タブごとのDOM要素・状態管理 ----
const tileElByTileId = new Map<TileId, HTMLElement>();
const tabBarElByTileId = new Map<TileId, HTMLDivElement>();
const tabBarReactRootByTileId = new Map<TileId, MemoRoot>();
/** タブバーの出し方（appearance.tabBar）。configが届くまでは既定の"auto"で動く */
let tabBarMode: TabBarMode = defaultAppearance.tabBar;
/** メニュー表示中・タブ名の編集中のタイル。オーバーレイのタブバーをマウスが離れても隠さない */
const tabBarPinnedTileIds = new Set<TileId>();

/**
 * Radixのメニュー（右クリックメニュー・ドロップダウン・サブメニュー）がどこかで開いているか。
 * メニューは画面の一部しか覆わないが、開く位置次第でブラウザタブやサイドバーのcustomViewに
 * 重なって裏へ回り、選べなくなる。メニューは部品ごとに開閉の状態を持っていて数が多いため、
 * 個別に配線せず、bodyへポータルされたメニューの有無をDOMから見る。ツールチップは同じ
 * ポータルに出るが、ホバーのたびにwebviewが消えるのを避けるため数えない
 */
let radixMenuOpen = false;

function syncRadixMenuOpen(): void {
  const open = document.querySelector('[data-radix-popper-content-wrapper] [role="menu"]') !== null;
  if (open === radixMenuOpen) return;
  radixMenuOpen = open;
  updateWebviewOverlayVisibility();
}

// Radixのポータルはdocument.body直下へ差し込まれる（閉じるアニメーションが終わると外れる）
new MutationObserver(syncRadixMenuOpen).observe(document.body, { childList: true });

/** マウスが上端にいるタイル。オーバーレイのタブバーを出す条件のうちマウス側の分 */
let hoveredTabBarTileId: TileId | null = null;
// shellProfilesは設定リロードのたびに配列ごと作り直されるため、参照比較の代わりに世代番号で見る
let shellProfilesVersion = 0;
const tabContentElByTabId = new Map<TabId, HTMLDivElement>();
const termElByTabId = new Map<TabId, HTMLDivElement>();
const cursorElByTabId = new Map<TabId, HTMLDivElement>();
const copyOverlayElByTabId = new Map<TabId, HTMLDivElement>();
/** コピーモード中のタブ（キー入力をPTYではなくbunのコピーモードへ回すかの判定に使う） */
const copyModeTabIds = new Set<TabId>();
/** コピーモードの検索文字列を入力中のタブ（IME確定・ペーストを検索文字列へ回すかの判定に使う） */
const copyModeSearchTabIds = new Set<TabId>();
const browserElByTabId = new Map<TabId, WebviewTagElement>();
/** ブラウザタブの.tab-content内で、webviewを重ねる位置を示す要素（webview本体は#browser-webview-layerにいる） */
const browserSlotElByTabId = new Map<TabId, HTMLDivElement>();
/**
 * 開いているBoardにかかわらず生きているブラウザタブ（全ワークスペース・全Boardぶん）。
 * 表示中のBoardにいないだけのタブは、webviewを破棄せず隠したまま残すために使う
 */
let liveBrowserTabIds = new Set<TabId>();
/** 直前にwebview要素へ写した矩形 */
const browserLayerRectByTabId = new Map<TabId, LayerRect>();
const browserToolbarRootByTabId = new Map<TabId, MemoRoot>();
// webviewId確定・初回dom-ready発火済みか（execBrowserJs/browserNavigateの前提条件判定に使う）
const browserDomReadyByTabId = new Map<TabId, boolean>();
// execBrowserJsの結果待ちPromiseの相関ID管理。host-message受信 or タイムアウトで解決・削除する
const execJsPendingByRequestId = new Map<
  string,
  { resolve: (r: { ok: true; result: unknown } | { ok: false; error: string }) => void }
>();
let execJsRequestSeq = 0;
/** tabId単位でpendingを絞り込めるよう、requestIdの先頭にtabIdを埋め込む（gcStale時の一括解決用） */
function execJsRequestIdPrefix(tabId: TabId): string {
  return `bjs-${tabId}-`;
}
const EXEC_JS_TIMEOUT_MS = 8000;
const NAVIGATE_LOAD_TIMEOUT_MS = 15000;
/** 初回のdid-navigateからdom-readyを待つ時間(ms)。過ぎたら読み込み状態を問い合わせる */
const DOM_READY_WATCHDOG_MS = 3000;
/** 読み込み状態の問い合わせへの返事を待つ時間(ms)。返事が無ければイベントブリッジが無いと見なす */
const DOM_READY_PROBE_TIMEOUT_MS = 2000;
const resizeObserverByTabId = new Map<TabId, ResizeObserver>();
const activeTabByTile = new Map<TileId, TabId>();
/** タイル内の全タブ。背面タブへ実測サイズを配る（sendResize参照）ために保持する */
const tabIdsByTileId = new Map<TileId, TabId[]>();
/** 一度でもresizeを送ったタブ。bun側のPTY起動保留が解除済みかの判定に使う */
const resizeSentTabIds = new Set<TabId>();
const splitElBySplitId = new Map<TileId, HTMLDivElement>();
const dividerElBySplitId = new Map<TileId, HTMLDivElement>();

// ---- React root ----
/**
 * React rootの薄いラッパー。**このファイルでは生の`Root`を直接持たず、必ずこれを経由する。**
 *
 * 理由: `reconcile()`がタイルごとに毎フレーム`root.render()`を無条件で呼ぶと、rendererプロセスの
 * メモリがJSヒープ外（Blink側）へ約5MB/秒積み上がって解放されず、数時間でWebView2 rendererが
 * OOMクラッシュしてウィンドウが真っ白になる。DOMノード数もJSヒープも横ばいのまま増えるため、
 * JS側からは見えないリークになる。
 *
 * そこで`render(element)`という「いつでも呼べる入口」を無くし、呼び出し側に
 * どちらの性質のrenderなのかを選ばせる:
 * - `renderIfChanged` … renderメッセージのたびに呼ばれる箇所。propsのキーが変わった時だけrenderする
 * - `renderOnEvent` … 呼ばれる回数が入力量に比例しない箇所（初期化・ユーザー操作起点）
 *
 * さらに、`renderOnEvent`が将来ホットパスへ紛れ込んだ場合に気づけるよう、
 * 1秒あたりのrender回数が閾値を超えたら一度だけ警告する。
 *
 * React rootが領域ごとに分かれているため、Tooltipが要求するTooltipProviderもここで全rootへ被せる。
 */
type MemoRoot = {
  /** keyが前回と同じならrenderしない（elementの構築自体も行わない） */
  renderIfChanged(key: string, build: () => ReactElement): void;
  /** 入力量に比例して呼ばれない箇所のrender */
  renderOnEvent(element: ReactElement): void;
  unmount(): void;
};

/** これを超える頻度でrenderされたら、ホットパスからのrenderを疑って警告する（1秒あたり） */
const RENDER_CANARY_PER_SECOND = 30;

function createMemoRoot(container: Element, name: string): MemoRoot {
  const root = createRoot(container);
  let lastKey: string | null = null;
  let windowStartMs = 0;
  let countInWindow = 0;
  let warned = false;

  const commit = (element: ReactElement) => {
    const now = performance.now();
    if (now - windowStartMs >= 1000) {
      windowStartMs = now;
      countInWindow = 0;
    }
    countInWindow++;
    if (!warned && countInWindow > RENDER_CANARY_PER_SECOND) {
      warned = true;
      sendMessage("log", {
        msg:
          `[warn] React root "${name}" が1秒間に${countInWindow}回renderされた。` +
          `renderIfChangedのキーが毎回変わっていないか、renderOnEventがホットパスに居ないか確認する` +
          `（rendererプロセスのメモリリークの原因になる）`,
      });
    }
    root.render(createElement(TooltipProvider, null, element));
  };

  return {
    renderIfChanged(key, build) {
      if (lastKey === key) return;
      lastKey = key;
      commit(build());
    },
    renderOnEvent(element) {
      // 次のrenderIfChangedが同じkeyでも確実にrenderし直せるよう、キャッシュは捨てる
      lastKey = null;
      commit(element);
    },
    unmount() {
      root.unmount();
    },
  };
}

// ---- サイドバー: 起動時に固定のReact root（closeやopen等に応じて中身だけ差し替える）----
const sidebarSwitcherRoot = createMemoRoot(sidebarSwitcherEl, "sidebar-switcher");
const sidebarWorkspaceListRoot = createMemoRoot(sidebarListEl, "sidebar-workspace-list");

// ---- ポップアップツールバー: 起動時に固定のReact root（propsは不変のため一度だけrenderする）----
const popupToolbarRoot = createMemoRoot(popupToolbarEl, "popup-toolbar");
popupToolbarRoot.renderOnEvent(
  createElement(PopupToolbar, {
    onPromote: () => sendMessage("promotePopup"),
    onMinimize: () => sendMessage("togglePopupVisibility"),
    onClose: () => sendMessage("closePopup"),
  }),
);

// ---- サイドバーツールバー（設定のsidebar.toolbar）: 設定・値・タイトルバーの状態が変わるたびrenderし直す ----
// 部品の並びはconfigで、source・renderを持つ部品の値はsidebarToolbarValuesでbun側から届く
const sidebarToolbarRoot = createMemoRoot(sidebarToolbarEl, "sidebar-toolbar");
/** configが届くまでは既定の並び（右にコマンドパレットのボタン）で出しておく */
let sidebarToolbarConfig: ResolvedSidebarToolbarConfig = {
  visible: true,
  css: "",
  sections: {
    left: [],
    right: [
      {
        id: "right-0",
        builtin: "command-palette",
        icon: "",
        label: "",
        html: "",
        tooltip: "",
        color: "",
        dynamic: false,
        runnable: false,
        action: null,
      },
    ],
  },
};
let sidebarToolbarValues: Record<string, StatusBarValue> = {};
let titleBarHidden = false;

function renderSidebarToolbar(): void {
  sidebarToolbarEl.hidden = !sidebarToolbarConfig.visible;
  sidebarToolbarRoot.renderOnEvent(
    createElement(SidebarToolbar, {
      config: sidebarToolbarConfig,
      values: sidebarToolbarValues,
      reserveWindowControls: titleBarHidden && navigator.userAgent.includes("Mac"),
      onOpenCommandPalette: () => openCommandPalette(),
      onRunItem: (id: string) => {
        sendMessage("runSidebarToolbarItem", { id });
        imeEl.focus({ preventScroll: true });
      },
      onAction: (action: KeybindAction) => {
        handleTileCommand(actionToTileCommand(action));
      },
    }),
  );
}
renderSidebarToolbar();

// ---- コマンドパレット: open状態が変わるたびrenderし直す ----
const commandPaletteRoot = createMemoRoot(commandPaletteRootEl, "command-palette");
let commandPaletteOpen = false;
// bun側からのkeybindingsメッセージ到達前はデフォルトキーバインドで表示する（keybindResolverと同様）
let lastKeybindingsConfig: KeybindingsConfig = defaultKeybindings;

function formatKeyToken(token: string): string {
  return token
    .split("+")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("+");
}

function shortcutLabelForAction(action: NonPaletteKeybindAction): string | undefined {
  const prefix = lastKeybindingsConfig.prefix;
  if (!prefix) return undefined;
  const entry = Object.entries(lastKeybindingsConfig.bindings ?? {}).find(
    ([, boundAction]) => boundAction === action,
  );
  if (!entry) return undefined;
  return `${formatKeyToken(prefix)} ${formatKeyToken(entry[0])}`;
}

/**
 * パレットを閉じ切った後にURL欄を掴み直すタブ。パレットのフォーカストラップは開いている間
 * 外へ出たフォーカスを引き戻し、閉じる際も開く前の要素へ戻すため、選択時点でURL欄へ
 * フォーカスしても残らない（onCloseAutoFocusが最後の機会になる）
 */
let commandPaletteCloseFocusTabId: TabId | null = null;

function renderCommandPalette(): void {
  updateWebviewOverlayVisibility();
  commandPaletteRoot.renderOnEvent(
    createElement(CommandPalette, {
      open: commandPaletteOpen,
      onOpenChange: (open: boolean) => {
        commandPaletteOpen = open;
        if (!open) imeEl.focus({ preventScroll: true });
        renderCommandPalette();
      },
      onSelectAction: (action: NonPaletteKeybindAction) => {
        commandPaletteCloseFocusTabId = action === "focus-url-bar" ? currentTabId : null;
        handleTileCommand(actionToTileCommand(action));
      },
      onCloseAutoFocus: (event: Event) => {
        const tabId = commandPaletteCloseFocusTabId;
        commandPaletteCloseFocusTabId = null;
        if (!tabId) return;
        event.preventDefault();
        focusBrowserUrlInput(tabId);
      },
      shellProfiles,
      onSelectShellProfile: (shellProfileId: string) => {
        if (!focusedTileId) return;
        sendMessage("newTab", { tileId: focusedTileId, shellProfileId });
      },
      sidebarViews: commandPaletteSidebarViews(),
      boardPhases,
      boards: commandPaletteBoards(),
      onSelectBoard: switchToBoard,
      workspaces: commandPaletteWorkspaces(),
      onSelectWorkspace: activateSidebarWorkspace,
      commandTemplates,
      onSelectCommandTemplate: openCommandTemplateDialog,
      shortcutLabelFor: shortcutLabelForAction,
    }),
  );
}

function openCommandPalette(): void {
  commandPaletteOpen = true;
  renderCommandPalette();
}

// ---- 確認ダイアログ: キーバインドから起動する破壊的操作向け（y/n・Escでキーボード操作完結）----
const confirmDialogRoot = createMemoRoot(confirmDialogRootEl, "confirm-dialog");
let confirmDialogOpen = false;
let confirmDialogTitle = "";
let confirmDialogDescription: string | undefined;
let confirmDialogDanger = false;
let confirmDialogOptions: ConfirmDialogOption[] | undefined;
let confirmDialogOnConfirm: ((checked: ConfirmDialogChecked) => void) | null = null;

function renderConfirmDialog(): void {
  updateWebviewOverlayVisibility();
  confirmDialogRoot.renderOnEvent(
    createElement(ConfirmDialog, {
      open: confirmDialogOpen,
      title: confirmDialogTitle,
      description: confirmDialogDescription,
      danger: confirmDialogDanger,
      options: confirmDialogOptions,
      onConfirm: (checked: ConfirmDialogChecked) => {
        const onConfirm = confirmDialogOnConfirm;
        closeConfirmDialog();
        onConfirm?.(checked);
      },
      onCancel: () => closeConfirmDialog(),
    }),
  );
}

function closeConfirmDialog(): void {
  confirmDialogOpen = false;
  confirmDialogDanger = false;
  confirmDialogOptions = undefined;
  confirmDialogOnConfirm = null;
  renderConfirmDialog();
  imeEl.focus({ preventScroll: true });
}

function openConfirmDialog(
  title: string,
  description: string | undefined,
  onConfirm: (checked: ConfirmDialogChecked) => void,
  danger = false,
  options?: ConfirmDialogOption[],
): void {
  confirmDialogTitle = title;
  confirmDialogDescription = description;
  confirmDialogDanger = danger;
  confirmDialogOptions = options;
  confirmDialogOnConfirm = onConfirm;
  confirmDialogOpen = true;
  renderConfirmDialog();
}

// ---- 入力ダイアログ: 名前変更向け（サイドバーを開いていなくてもキーボードだけで完結できる）----
const promptDialogRoot = createMemoRoot(promptDialogRootEl, "prompt-dialog");
let promptDialogOpen = false;
let promptDialogTitle = "";
let promptDialogDescription: string | undefined;
let promptDialogInitialValue = "";
let promptDialogOnSubmit: ((value: string) => void) | null = null;

function renderPromptDialog(): void {
  updateWebviewOverlayVisibility();
  promptDialogRoot.renderOnEvent(
    createElement(PromptDialog, {
      open: promptDialogOpen,
      title: promptDialogTitle,
      description: promptDialogDescription,
      initialValue: promptDialogInitialValue,
      onSubmit: (value: string) => {
        const onSubmit = promptDialogOnSubmit;
        closePromptDialog();
        onSubmit?.(value);
      },
      onCancel: () => closePromptDialog(),
    }),
  );
}

function closePromptDialog(): void {
  promptDialogOpen = false;
  promptDialogOnSubmit = null;
  renderPromptDialog();
  imeEl.focus({ preventScroll: true });
}

function openPromptDialog(
  title: string,
  description: string | undefined,
  initialValue: string,
  onSubmit: (value: string) => void,
): void {
  promptDialogTitle = title;
  promptDialogDescription = description;
  promptDialogInitialValue = initialValue;
  promptDialogOnSubmit = onSubmit;
  promptDialogOpen = true;
  renderPromptDialog();
}

// ---- コマンドテンプレートの入力モーダル: commandの{{name}}を埋めてアクティブなタブへ入力する ----
const commandTemplateDialogRoot = createMemoRoot(
  commandTemplateDialogRootEl,
  "command-template-dialog",
);
let commandTemplateDialogOpen = false;
/** 選択肢を取り寄せている間はnull */
let commandTemplateDialogTemplate: PreparedCommandTemplate | null = null;
/**
 * 開いた時点のアクティブなタブ。貼る先はここで固定する（モーダルを開いている間に
 * 描画でcurrentTabIdが動いても、開いたときに見ていたタブへ入れる）
 */
let commandTemplateDialogTabId: TabId | null = null;
/** 取り寄せ中に開き直された・閉じられたとき、古い応答で中身を上書きしないための世代 */
let commandTemplateDialogGeneration = 0;
const modKeyLabel = navigator.userAgent.includes("Mac") ? "Cmd" : "Ctrl";

function renderCommandTemplateDialog(): void {
  updateWebviewOverlayVisibility();
  commandTemplateDialogRoot.renderOnEvent(
    createElement(CommandTemplateDialog, {
      open: commandTemplateDialogOpen,
      template: commandTemplateDialogTemplate,
      modKeyLabel,
      onSubmit: (values: Record<string, string>, action: CommandTemplateAction) => {
        const template = commandTemplateDialogTemplate;
        const tabId = commandTemplateDialogTabId;
        closeCommandTemplateDialog();
        if (!template) return;
        sendMessage("submitCommandTemplate", {
          templateId: template.id,
          tabId,
          values,
          action,
        });
      },
      onCancel: () => closeCommandTemplateDialog(),
      onCloseAutoFocus: (event: Event) => {
        event.preventDefault();
        imeEl.focus({ preventScroll: true });
      },
    }),
  );
}

function closeCommandTemplateDialog(): void {
  commandTemplateDialogOpen = false;
  commandTemplateDialogGeneration++;
  renderCommandTemplateDialog();
  imeEl.focus({ preventScroll: true });
}

async function openCommandTemplateDialog(templateId: string): Promise<void> {
  const generation = ++commandTemplateDialogGeneration;
  commandTemplateDialogTabId = currentTabId;
  commandTemplateDialogTemplate = null;
  commandTemplateDialogOpen = true;
  renderCommandTemplateDialog();
  let template: PreparedCommandTemplate | null = null;
  try {
    ({ template } = await rpc.request.prepareCommandTemplate({
      templateId,
      tabId: commandTemplateDialogTabId,
    }));
  } catch (err) {
    sendMessage("log", { msg: `prepareCommandTemplate failed: ${String(err)}` });
  }
  if (generation !== commandTemplateDialogGeneration) return;
  if (!template) {
    closeCommandTemplateDialog();
    return;
  }
  commandTemplateDialogTemplate = template;
  renderCommandTemplateDialog();
}

// ---- 設定モーダル: 現在有効な設定値の一覧（CLIのniwaterm config showと同じ内容）----
const configDialogRoot = createMemoRoot(configDialogRootEl, "config-dialog");
let configDialogOpen = false;
// bun側からのconfigメッセージ到達前は中身が無い。開かれたら読み込み中として出す
let lastConfigSummary: ConfigSummary | null = null;

function renderConfigDialog(): void {
  updateWebviewOverlayVisibility();
  configDialogRoot.renderOnEvent(
    createElement(ConfigDialog, {
      open: configDialogOpen,
      summary: lastConfigSummary,
      onOpenChange: (open: boolean) => {
        configDialogOpen = open;
        if (!open) imeEl.focus({ preventScroll: true });
        renderConfigDialog();
      },
    }),
  );
}

// ---- 移動先ワークスペースのピッカー: Boardをどのワークスペースへ移すか選ぶ ----
const workspacePickerRoot = createMemoRoot(workspacePickerRootEl, "workspace-picker");
let workspacePickerOpen = false;
let workspacePickerHeading = "";
let workspacePickerItems: WorkspacePickerItem[] = [];
let workspacePickerOnSelect: ((workspaceId: WorkspaceId) => void) | null = null;

function renderWorkspacePicker(): void {
  updateWebviewOverlayVisibility();
  workspacePickerRoot.renderOnEvent(
    createElement(WorkspacePicker, {
      open: workspacePickerOpen,
      heading: workspacePickerHeading,
      items: workspacePickerItems,
      onOpenChange: (open: boolean) => {
        workspacePickerOpen = open;
        if (!open) {
          workspacePickerOnSelect = null;
          imeEl.focus({ preventScroll: true });
        }
        renderWorkspacePicker();
      },
      onSelect: (workspaceId: WorkspaceId) => workspacePickerOnSelect?.(workspaceId),
    }),
  );
}

function openWorkspacePicker(
  heading: string,
  items: WorkspacePickerItem[],
  onSelect: (workspaceId: WorkspaceId) => void,
): void {
  workspacePickerHeading = heading;
  workspacePickerItems = items;
  workspacePickerOnSelect = onSelect;
  workspacePickerOpen = true;
  renderWorkspacePicker();
}

// ---- 作業フェーズのピッカー: アクティブBoardへ付けるフェーズを候補から選ぶ ----
const phasePickerRoot = createMemoRoot(phasePickerRootEl, "phase-picker");
let phasePickerOpen = false;
let phasePickerHeading = "";
let phasePickerCurrent: ResolvedBoardPhase | null = null;
let phasePickerOnSelect: ((phaseId: string | null) => void) | null = null;

function renderPhasePicker(): void {
  updateWebviewOverlayVisibility();
  phasePickerRoot.renderOnEvent(
    createElement(PhasePicker, {
      open: phasePickerOpen,
      heading: phasePickerHeading,
      phases: boardPhases,
      current: phasePickerCurrent,
      onOpenChange: (open: boolean) => {
        phasePickerOpen = open;
        if (!open) {
          phasePickerOnSelect = null;
          imeEl.focus({ preventScroll: true });
        }
        renderPhasePicker();
      },
      onSelect: (phaseId: string | null) => phasePickerOnSelect?.(phaseId),
    }),
  );
}

function openPhasePicker(
  heading: string,
  current: ResolvedBoardPhase | null,
  onSelect: (phaseId: string | null) => void,
): void {
  phasePickerHeading = heading;
  phasePickerCurrent = current;
  phasePickerOnSelect = onSelect;
  phasePickerOpen = true;
  renderPhasePicker();
}

// ---- サイドバーのユーザー定義HTML UI（customViews）----
/** サイドバーへ出しているcustomViewのOOPIF。初めてそのビューを出すときに作り、以降は使い回す */
interface CustomViewPanel {
  webviewEl: WebviewTagElement;
  /** 今読み込んでいるURL。設定のホットリロードで変わったかの判定に使う */
  url: string;
}
/** bun側で解決されたcustomView一覧（configメッセージで受信）。設定に並べた順 */
let customViews: ResolvedCustomViewConfig[] = [];
/** Boardへ付けられるフェーズの候補（configメッセージで受信）。設定に並べた順 */
let boardPhases: ResolvedBoardPhase[] = [];
/** Board行のステータスラインに並べる項目（configメッセージで受信）。設定に並べた順 */
let boardStatusItems: ResolvedSidebarBoardStatusItem[] = defaultSidebarConfig.boardStatus;
// サイドバー関連の設定が変わったことをrenderSidebarのキャッシュキーへ伝える連番
// （shellProfilesVersionと同じ役割）
let sidebarConfigVersion = 0;
const customViewPanelById = new Map<string, CustomViewPanel>();
/** customViewのHTMLへ渡す配色。ターミナルと同じ値を使い、HTML側がサイドバーへ馴染ませられるようにする */
let customViewTheme: CustomViewTheme = {
  background: defaultAppearance.background,
  foreground: defaultAppearance.foreground,
  backgroundImage: defaultAppearance.backgroundImage,
};
/**
 * 結果待ちのniwaterm.callと、返送先のwebview。callIdはwebviewIdを含むため全webviewで一意で、
 * bun側は結果を全ウィンドウへ配る（自分が出したcallIdでなければここに無く、無視される）
 */
const customViewCallWebviewByCallId = new Map<string, WebviewTagElement>();
/** サイドバーに出しているビューのid。ワークスペース一覧はWORKSPACES_VIEW_ID */
let sidebarViewId: string = WORKSPACES_VIEW_ID;

let focusedTileId: TileId | null = null;
// フォーカス中タイルのactiveTabId（キー入力・ペーストの送信先）
let currentTabId: TabId | null = null;
// 一時的にズーム表示中のtileId（tmuxのresize-pane -Z相当）。bun側が真実の情報源で、render()経由でのみ更新する
let zoomedTileId: TileId | null = null;
// 直近のrender()で受け取ったlayout。cycleTab等、キー操作時にDOM待ちせず参照するために保持する
let lastLayout: TileNode | null = null;
// 直近のrender()で受け取ったアクティブワークスペースのタブ名。タブバーのラベル表示に使う
let lastTabNames: Record<TabId, string> = {};
// ベルが鳴ったまま未読のタブ。タブバーの印に使う
let lastBellTabIds: Set<TabId> = new Set();
let lastAutoZoomTabIds: Set<TabId> = new Set();
// ワークスペース切替（Cmd+Option+]/[）の次/前の対象を解決するために保持する
let activeWorkspaceId: WorkspaceId | null = null;
let workspaceIds: WorkspaceId[] = [];
// Board切替（next-board/prev-board）の次/前の対象を解決するために保持する。
// アクティブワークスペース分のみ（render()はアクティブワークスペースのBoard群しか送らない）
let activeBoardId: BoardId | null = null;
let boardIds: BoardId[] = [];
// ポップアップ（タイルに所属しない一時的な画面。ADR 0005）の現在のtabId・表示状態
let currentPopupTabId: TabId | null = null;
let popupVisible = false;
let popupResizeObserver: ResizeObserver | null = null;
// ポップアップ枠のドラッグ中（移動・リサイズ）。renderが来てもインラインstyleを上書きせず、
// PTYへもresizeを送らないためのガード
let draggingPopup = false;
// ドラッグ中にpopupが閉じる・昇格する・別ワークスペースへ移るといった割り込みが起きたときの中断口
let cancelPopupDrag: (() => void) | null = null;
// ドラッグ確定直後、bun側がまだ古いジオメトリのrenderを返す可能性があるため、
// bunが確定値に追いつくまでローカルの値を維持する（pendingSplitRatioと同じ仕組み）
let pendingPopupGeometry: PopupGeometry | null = null;
// ドラッグ中のsplitId。reconcile時にflexスタイルを上書きしないようにするためのガード
let draggingSplitId: TileId | null = null;
// ドラッグ確定直後、bun側のtreeがまだ古いratioのままのrenderが届く可能性があるため、
// bunのratioが確定値に追いつくまでローカルのratioを維持する（それまでの間、古いratioで
// flexスタイルが巻き戻されてResizeObserverが誤ったcolsを送ってしまうのを防ぐ）
let pendingSplitRatio: { splitId: TileId; ratio: number } | null = null;
// appearance.tileAnimation。分割・ズームでタイルが広がる（縮む）アニメーションを付けるか
let tileAnimationEnabled = defaultAppearance.tileAnimation;
// 実行中のタイルのアニメーション（分割・ズーム）の数。0より大きい間はタイルのResizeObserverが
// PTYへresizeを送らない
let runningTileAnimations = 0;
const TILE_ANIMATION_MS = 150;
// タイルのアニメーション中にResizeObserverが送信を見送ったタブ。最後のアニメーションが終わったときに
// 確定サイズを送る。見送られるのはアニメーションするタイルだけではなく、同じrenderで生まれた
// 別の分割のタイルも含む（レイアウトプリセットは複数の分割を1回のrenderで届ける）ため、
// タイルではなく見送った事実で拾う。拾い漏らすとbun側のPTY起動保留が解けず、そのタブは起動しない
const tileAnimationDeferredTabIds = new Set<TabId>();
// reconcile()がタイルの出し隠しに使うズーム対象。bun側の状態であるzoomedTileIdとは、ズームして
// いくアニメーションの間だけずれる。対象が広がりきるまでは他のタイルも見せておき、終わってから隠す
let layoutZoomedTileId: TileId | null = null;
// 直近のrender()で描いたBoard。Board切替をまたいだズーム・タイルを閉じる変化はアニメーションしない
let layoutBoardId: BoardId | null = null;
// 実行中のズームしていくアニメーション。別のズーム状態やBoardのrenderが来たら打ち切る
let pendingZoomIn: { tileId: TileId; cancel: () => void } | null = null;
// 実行中のタイルを閉じるアニメーション。閉じたタイルを縮めきるまで、畳まれる前のsplitごと描き続ける
let pendingClose: { collapsed: CollapsedSplit; cancel: () => void } | null = null;
// 直近のrenderLayout()に渡したタブの描画状態。アニメーションが終わったときの描き直しに使う
let lastRenderedTabs: Record<TabId, TabRenderState> = {};
// bun側からのkeybindingsメッセージ到達前はデフォルトキーバインドにフォールバックする。
// プラットフォーム別デフォルト（direct: Windowsのみコピー・ペーストを直接ショートカット化）の
// 解決はbun側が行うため、ここではmacOS向けの値になる。configメッセージ到達時に正しいテーブルへ差し替わる
let compiledKeybindings = compileKeybindings(defaultKeybindings);
let keybindResolver = createKeybindResolver(compiledKeybindings);
// 直近のrender()で受け取った全ワークスペースの一覧。サイドバーを開いた瞬間に再描画するため保持する
let lastWorkspaces: WorkspaceListEntry[] = [];
// bun側で解決されたシェルプロファイル一覧（configメッセージで受信）。+ボタン横のドロップダウンに表示する
let shellProfiles: ShellProfile[] = [];
// コマンドパレットに並べるコマンドテンプレート（configメッセージで受信）
let commandTemplates: ResolvedCommandTemplateConfig[] = [];
// bun側で解決されたマウス設定（configメッセージで受信）。copy-on-selectの有効・無効に使う
let mouseConfig: ResolvedMouseConfig = defaultMouseConfig;
// リンク関連の状態。configが届くまでrulesは空なので、素のURLの検出は行われない
let linkConfig: ResolvedLinkConfig = { rules: [], modifier: "ctrl", open: "external" };
let compiledLinkRules: CompiledLinkRule[] = [];
/** 描画済みテキストの行分割のキャッシュ。.termのinnerHTML差し替えのたびに捨てる */
const termLinesByTabId = new Map<TabId, string[]>();
/** 表示中のHTMLのビューポート先頭の画面座標行（TerminalRenderState.viewportOffset）。描画保留中は保留前の値 */
const termViewportOffsetByTabId = new Map<TabId, number>();
/** 最後にマウスが居た位置と修飾キーの状態。打鍵・再描画からホバー表示を更新するために持つ */
let lastMouseTarget: EventTarget | null = null;
let lastMouseClientX = 0;
let lastMouseClientY = 0;
let linkModifierDown = false;
/** 下線を重ねている.term。カーソル形状を戻すために覚えておく */
let linkHoverTermEl: HTMLDivElement | null = null;
/** 押した時点のリンク。同じリンクの上でボタンを離した時に開く */
let pressedLink: { tabId: TabId; url: string; text: string } | null = null;

const SIDEBAR_OPEN_STORAGE_KEY = "niwaterm:sidebarOpen";

function loadSidebarOpen(): boolean {
  try {
    const stored = localStorage.getItem(SIDEBAR_OPEN_STORAGE_KEY);
    return stored === null ? true : stored === "1";
  } catch {
    return true;
  }
}

function saveSidebarOpen(open: boolean): void {
  try {
    localStorage.setItem(SIDEBAR_OPEN_STORAGE_KEY, open ? "1" : "0");
  } catch {
    // 保存できなくても致命的ではない（次回起動時はデフォルト「開」にフォールバックする）
  }
}

let sidebarOpen = loadSidebarOpen();

const SIDEBAR_WIDTH_STORAGE_KEY = "niwaterm:sidebarWidth";
const DEFAULT_SIDEBAR_WIDTH_PX = 200;
const MIN_SIDEBAR_WIDTH_PX = 150;
const MAX_SIDEBAR_WIDTH_RATIO = 0.5;

function loadSidebarWidth(): number {
  try {
    const stored = localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    const width = stored === null ? Number.NaN : Number.parseFloat(stored);
    return Number.isFinite(width) ? width : DEFAULT_SIDEBAR_WIDTH_PX;
  } catch {
    return DEFAULT_SIDEBAR_WIDTH_PX;
  }
}

function saveSidebarWidth(width: number): void {
  try {
    localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, `${width}`);
  } catch {
    // 保存できなくても致命的ではない（次回起動時はデフォルト幅にフォールバックする）
  }
}

let sidebarWidth = loadSidebarWidth();
// サイドバーdivider用のドラッグ中フラグ（タイル分割のdraggingSplitIdと同様、
// ResizeObserver経由のresize送信を抑制するために使う）
let draggingSidebar = false;

function applySidebarWidth(width: number): void {
  document.documentElement.style.setProperty("--sidebar-width", `${width}px`);
}

// ---- 256色パレットのCSS変数を定義する（formatter出力が var(--vt-palette-N) を参照する）----
// ANSI 0-15（標準色）は外観設定で変更可能なため、外観変更のたびに呼ばれるapplyAnsiPaletteに分離する。
// 16-231(6x6x6キューブ)/232-255(グレースケール)は固定計算式でユーザー設定に依存しないため起動時1回でよい。
function applyAnsiPalette(colors: readonly string[]) {
  const root = document.documentElement.style;
  for (let i = 0; i < 16; i++) {
    root.setProperty(`--vt-palette-${i}`, colors[i] ?? "#ffffff");
  }
}

function setupPalette() {
  const root = document.documentElement.style;
  // 16-231: 6x6x6 カラーキューブ
  const steps = [0, 95, 135, 175, 215, 255];
  for (let i = 16; i < 232; i++) {
    const n = i - 16;
    const r = steps[Math.floor(n / 36)];
    const g = steps[Math.floor(n / 6) % 6];
    const b = steps[n % 6];
    root.setProperty(`--vt-palette-${i}`, `rgb(${r} ${g} ${b})`);
  }
  // 232-255: グレースケール
  for (let i = 232; i < 256; i++) {
    const v = 8 + (i - 232) * 10;
    root.setProperty(`--vt-palette-${i}`, `rgb(${v} ${v} ${v})`);
  }
}

/**
 * タイトルバーを隠しているときは、代わりにサイドバーのツールバーでウィンドウを動かせるようにする。
 * ウィンドウ自体のスタイルは生成時に決まるため、ここで切り替わるのはwebview側だけ
 * （設定を変えた直後は再起動するまでネイティブ側と食い違う）。
 *
 * macOSの`hiddenInset`はウィンドウ操作ボタンをコンテンツへ重ねて残すため、ツールバーの左の区画は
 * そのぶん右へずらす
 */
function applyTitleBarMode(mode: TitleBarMode) {
  sidebarToolbarEl.classList.toggle(DRAG_REGION_CLASS, mode === "hidden");
  if (titleBarHidden === (mode === "hidden")) return;
  titleBarHidden = mode === "hidden";
  renderSidebarToolbar();
}

let colorProbeCanvas: HTMLCanvasElement | undefined;

/**
 * CSSカラー値を実際に1px塗って読み戻し、RGBへ解決する。
 * 名前付き色・hsl()・color-mix()などユーザーが書ける記法をすべて自前で解釈せずに済ませるため、
 * ブラウザの色解決をそのまま借りる。解釈できない値は透明として塗られるのでnullを返す
 */
function resolveColorToRgb(value: string): [number, number, number] | null {
  const canvas = (colorProbeCanvas ??= document.createElement("canvas"));
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = value;
  ctx.fillRect(0, 0, 1, 1);
  let data: Uint8ClampedArray;
  try {
    data = ctx.getImageData(0, 0, 1, 1).data;
  } catch {
    return null;
  }
  if ((data[3] ?? 0) === 0) return null;
  return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0];
}

/**
 * 背景の明暗をUI側へ伝える。shadcnのデザイントークン自体はforeground/backgroundからの
 * color-mixで両方向に成り立つが、それだけでは足りない2つをここで切り替える。
 * - color-scheme: フォームコントロール・スクロールバーのUA既定色。CSSのinheritでは
 *   上書きできないため、地の明暗と食い違うと入力文字が読めなくなる
 * - .darkクラス: shadcnコンポーネントが持つ`dark:`バリアント（枠線の濃さ等の微調整）
 */
function applyThemeMode(background: string) {
  const rgb = resolveColorToRgb(background);
  const light = rgb !== null && isLightBackground(rgb[0], rgb[1], rgb[2]);
  document.documentElement.style.setProperty("--ui-color-scheme", light ? "light" : "dark");
  document.documentElement.classList.toggle("dark", !light);
}

// ---- 外観設定（フォント・カラーテーマ）の適用 ----
function applyAppearance(config: ResolvedAppearanceConfig) {
  const root = document.documentElement.style;
  root.setProperty("--term-font", config.fontFamily);
  root.setProperty("--term-font-size", `${config.fontSize}px`);
  root.setProperty("--term-line-height", `${config.lineHeight}px`);
  root.setProperty("--term-fg", config.foreground);
  root.setProperty("--term-bg", config.background);
  root.setProperty("--term-cursor", config.cursor);
  customViewTheme = {
    background: config.background,
    foreground: config.foreground,
    backgroundImage: config.backgroundImage,
  };
  // color-mix()へ渡す割合。calc()を挟まず済むよう、パーセント文字列にしてから渡す
  root.setProperty("--term-bg-opacity", `${config.backgroundOpacity * 100}%`);
  root.setProperty("--term-bg-image", config.backgroundImage);
  root.setProperty("--ui-border", config.ui.border);
  root.setProperty("--ui-accent", config.ui.accent);
  root.setProperty("--ui-warning", config.ui.warning);
  root.setProperty("--ui-success", config.ui.success);
  root.setProperty("--ui-danger", config.ui.danger);
  root.setProperty("--ui-badge-fg", config.ui.badgeForeground);
  root.setProperty("--ui-scrollbar", config.ui.scrollbar);
  root.setProperty("--tile-radius", `${config.tileBorderRadius}px`);
  // 余白が変わるとタイル内寸も変わる。下のsendResizeが実寸を送り直す
  root.setProperty("--tile-inset", `${tileContentInset(config.tileBorderRadius)}px`);
  root.setProperty("--tile-gap", `${config.tileGap}px`);
  root.setProperty("--tile-inactive-dim", String(config.inactiveTileDim));
  root.setProperty("--tile-shadow", config.tileShadow);
  applyThemeMode(config.background);
  applyAnsiPalette(config.ansiColors);
  applyTitleBarMode(config.titleBar);
  tabBarMode = config.tabBar;
  tileAnimationEnabled = config.tileAnimation;
  // ツールバーの出し方が変わると.termの高さも変わる。popupのResizeObserverが実寸を送り直す
  popupBoxEl.classList.toggle("toolbar-hover", config.popupToolbar === "hover");
  // タブバーの出し方が変わると.tile-contentの高さも変わる。下のsendResizeが実寸を送り直す
  for (const tileId of tabBarElByTileId.keys()) updateTabBarOverlay(tileId);
  // 罫線・ブロック文字を行の高さへ合わせる変換はフォント・サイズ・行高に依存するため測り直す
  updateCellGlyphTransform();
  // フォントサイズ変更でcellWidth/cellHeightが変わりうるため、表示中の全タブへ再計測・再送する
  for (const tabId of activeTabByTile.values()) {
    sendResize(tabId);
  }
}

// ---- RPC ----

// bunからの最初の応答(config/render)を受け取ったか。Electrobunのwebview→bun RPCソケットが
// 別インスタンスへ誤接続していないかの判定に使う（このファイル末尾の起動処理を参照）
let hostRpcReplyReceived = false;

const rpc = Electroview.defineRPC<NiwaRPC>({
  maxRequestTime: 5000,
  handlers: {
    requests: {
      browserNavigate: ({ tabId, url }: { tabId: TabId; url: string }) =>
        browserNavigate(tabId, url),
      execBrowserJs: ({ tabId, code }: { tabId: TabId; code: string }) =>
        execBrowserJs(tabId, code),
    },
    messages: {
      render: (p: AppRenderState) => {
        hostRpcReplyReceived = true;
        activeWorkspaceId = p.activeWorkspaceId;
        workspaceIds = p.workspaceIds;
        activeBoardId = p.workspace.activeBoardId;
        boardIds = p.workspace.boardIds;
        // gcStaleより前に確定させる（別Boardへ移っただけのブラウザタブを破棄しないため）
        liveBrowserTabIds = collectBrowserTabIds(p.workspaces);
        pendingSpawnLayouts = p.pendingSpawnLayouts;
        scheduleHiddenBoardSpawn();
        const activeBoard = p.workspace.board;
        if (!activeBoard) {
          renderNoBoard();
          lastWorkspaces = p.workspaces;
          if (sidebarOpen) renderSidebar(lastWorkspaces, activeWorkspaceId);
          statusBar.refreshMode();
          return;
        }
        setNoBoardVisible(false);
        const prevLayout = lastLayout;
        lastLayout = activeBoard.layout;
        lastTabNames = activeBoard.tabNames;
        lastBellTabIds = new Set(activeBoard.bellTabIds);
        lastAutoZoomTabIds = new Set(activeBoard.autoZoomTabIds);
        // reconcile()がzoomedTileIdをモジュールスコープ変数から直接参照するため、
        // renderLayout()より前に確定させる必要がある（後回しにすると常に1render分古い
        // ズーム状態でreconcileしてしまい、ズーム切り替えの反映が一拍遅れて見た目が壊れる）
        zoomedTileId = activeBoard.zoomedTileId;
        const sameBoard = activeBoardId === layoutBoardId;
        layoutBoardId = activeBoardId;
        // 閉じる側はズーム前の状態（layoutZoomedTileId）を見るので、planZoomAnimationより先に決める
        const closePlan = planCloseAnimation(prevLayout, activeBoard.layout, sameBoard);
        const zoomAnimation = planZoomAnimation(activeBoard.layout, sameBoard);
        // 昇格（promote）時、popupだったtabIdがここで通常タブとしてDOM登録される。
        // 後続のapplyPopupStateのteardownPopupContentはこの登録が既に上書き済みか判定して
        // 動くため、renderLayout→applyPopupStateの順序は変更しないこと
        renderLayout(closePlan.layout, activeBoard.tabs);
        if (closePlan.start) animateTileClose(closePlan.start);
        if (zoomAnimation) animateZoom(activeBoard.layout, zoomAnimation);
        lastWorkspaces = p.workspaces;
        if (sidebarOpen) renderSidebar(lastWorkspaces, activeWorkspaceId);
        focusedTileId = activeBoard.focusedTileId;
        applyPopupState(p.workspace.popup);
        // ポップアップ表示中はキー入力・ペーストの送信先をポップアップへ向ける
        currentTabId =
          popupVisible && currentPopupTabId
            ? currentPopupTabId
            : ((focusedTileId && activeTabByTile.get(focusedTileId)) ?? null);
        updateFocusHighlight();
        for (const tabId of Object.keys(activeBoard.tabs)) {
          const renderState = activeBoard.tabs[tabId];
          if (!renderState || renderState.kind !== "terminal") continue;
          // パレットは.term要素の有無に関わらず反映する（DOM生成待ちのタブが先に
          // 送ってきた分を取りこぼすと、以後は差分なし扱いで二度と届かないため）
          applyPaletteCss(renderState.paletteCss);
          // 画像も同じ理由で.termの有無に関わらず受け取る（bun側は送った時点で送信済みとみなす）
          storeKittyImages(renderState.kittyImages);
          const termEl = termElByTabId.get(tabId);
          if (!termEl) continue;
          applyTermHtml(
            tabId,
            termEl,
            renderState.html,
            renderState.viewportOffset,
            renderState.renderHeld,
          );
          applyKittyGraphics(termEl, renderState.kittyPlacements, cellWidth, cellHeight);
          // スクロールバック閲覧中はhtmlがその位置の内容になり、cursorX/Yは
          // アクティブエリア（最新行）側の座標のまま非表示にする（対応する画面外のため）。
          // 加えて、フォーカスしていないタイルのタブではカーソルを表示しない（tmux同様の挙動）
          // コピーモード中は専用カーソル（オーバーレイ）だけを見せる
          updateCursorForTab(
            tabId,
            renderState.cursorX,
            renderState.cursorY,
            renderState.cursorVisible &&
              renderState.viewportPinned &&
              tabId === currentTabId &&
              renderState.copyMode === null,
            renderState.cursorShape,
          );
          updateCopyModeForTab(tabId, renderState.copyMode);
          applyMouseShape(termEl, renderState.mouseShape);
          mouseTrackingByTabId.set(tabId, {
            tracking: renderState.mouseTracking,
            anyMotion: renderState.mouseAnyMotion,
          });
          updateScrollIndicator(tabId, renderState.viewportPinned || renderState.copyMode !== null);
          if (tabId === currentTabId && renderState.viewportPinned) {
            updateImePosition(renderState.cursorX, renderState.cursorY);
          }
        }
        pruneKittyImages();
        // コピーモードの出入り・フォーカス中タブの切り替えはどちらも描画で届く
        statusBar.refreshMode();
      },
      config: ({
        keybindings,
        appearance,
        mouse,
        link,
        customViews: views,
        hoverButtons: hoverButtonConfigs,
        commandTemplates: nextCommandTemplates,
        statusBar: statusBarConfig,
        sidebarToolbar: nextSidebarToolbarConfig,
        shellProfiles: profiles,
        boardPhases: phases,
        boardStatus,
        configSummary,
      }: {
        keybindings: KeybindingsConfig;
        appearance: ResolvedAppearanceConfig;
        mouse: ResolvedMouseConfig;
        link: ResolvedLinkConfig;
        customViews: ResolvedCustomViewConfig[];
        hoverButtons: ResolvedHoverButtonConfig[];
        commandTemplates: ResolvedCommandTemplateConfig[];
        statusBar: ResolvedStatusBarConfig;
        sidebarToolbar: ResolvedSidebarToolbarConfig;
        shellProfiles: ShellProfile[];
        boardPhases: ResolvedBoardPhase[];
        boardStatus: ResolvedSidebarBoardStatusItem[];
        configSummary: ConfigSummary;
      }) => {
        hostRpcReplyReceived = true;
        compiledKeybindings = compileKeybindings(keybindings);
        keybindResolver = createKeybindResolver(compiledKeybindings);
        reinjectBrowserKeyForward();
        lastKeybindingsConfig = keybindings;
        if (!noBoardEl.hidden) renderNoBoardContent();
        applyAppearance(appearance);
        configReceived = true;
        scheduleHiddenBoardSpawn();
        mouseConfig = mouse;
        linkConfig = link;
        compiledLinkRules = compileLinkRules(link.rules);
        applyCustomViews(views);
        hoverButtons.setConfig(hoverButtonConfigs);
        commandTemplates = nextCommandTemplates;
        statusBar.setConfig(statusBarConfig);
        sidebarToolbarConfig = nextSidebarToolbarConfig;
        renderSidebarToolbar();
        shellProfiles = profiles;
        shellProfilesVersion++;
        boardPhases = phases;
        boardStatusItems = boardStatus;
        // フェーズのラベル・配色とステータスラインの構成は設定由来なので、
        // renderSidebarのキャッシュキーにも効かせる
        sidebarConfigVersion++;
        if (sidebarOpen) renderSidebar(lastWorkspaces, activeWorkspaceId);
        // configの到達タイミングは既存タイルの最終renderより後になりうるため、
        // ドロップダウンの中身（shellProfiles）とツールチップのショートカット表示を最新化するために
        // 明示的に再renderする
        for (const tileId of tabBarReactRootByTileId.keys()) renderTileTabBar(tileId);
        // ショートカット表示（prefix+2打目キー）を最新のkeybindingsで再renderする
        renderCommandPalette();
        // フォントサイズのズーム・設定ファイルのホットリロードはどちらもconfigメッセージで届く。
        // 開いたままのモーダルも最新値へ追従させる
        lastConfigSummary = configSummary;
        renderConfigDialog();
      },
      statusBarValues: ({ values }: { values: Record<string, StatusBarValue> }) => {
        statusBar.setValues(values);
      },
      sidebarToolbarValues: ({ values }: { values: Record<string, StatusBarValue> }) => {
        sidebarToolbarValues = values;
        renderSidebarToolbar();
      },
      statusBarHidden: ({ hidden }: { hidden: boolean }) => {
        statusBar.setHidden(hidden);
      },
      hoverButtonTabs: ({ byTabId }: { byTabId: Record<TabId, string[]> }) => {
        hoverButtons.setActiveButtons(byTabId);
      },
      revealHoverButton: ({
        tabId,
        position,
      }: {
        tabId: TabId;
        position: HoverButtonPosition | null;
      }) => {
        hoverButtons.pin(tabId, position);
      },
      openCommandTemplate: ({ templateId }: { templateId: string }) => {
        void openCommandTemplateDialog(templateId);
      },
      copied: ({ chars, lines }: { chars: number; lines: number }) => {
        showCopiedBadge(chars, lines);
      },
      setSidebarView: ({ viewId }: { viewId: string }) => {
        showSidebarView(viewId);
      },
      customViewCallResult: ({
        callId,
        ...result
      }: CustomViewCallResultPayload & { callId: string }) => {
        // 結果は全ウィンドウへ配られる。自分が出したcallIdでなければ返送先が無い
        const webviewEl = customViewCallWebviewByCallId.get(callId);
        if (!webviewEl) return;
        customViewCallWebviewByCallId.delete(callId);
        webviewEl.executeJavascript(buildCustomViewResolveScript(callId, result));
      },
    },
  },
});

const electroview = new Electrobun.Electroview({ rpc });

function sendMessage(name: string, payload?: unknown) {
  (rpc as any)?.send?.[name]?.(payload ?? {});
}

// ---- セル計測 ----
let cellWidth = 8;
let cellHeight = 18;

function measureCell() {
  const rect = measureEl.getBoundingClientRect();
  if (rect.width > 0) cellWidth = rect.width;
  if (rect.height > 0) cellHeight = rect.height;
  // .wide の幅計算（2セル幅）用にCSS変数へ反映する
  document.documentElement.style.setProperty("--cell-w", `${cellWidth}px`);
  syncCellMismatchCache(getComputedStyle(measureEl));
}

// ---- 罫線・ブロック文字のセル充填 ----
// フォントの█のインク矩形を行ボックス全体へ写す変換をCSS変数として持ち、
// .cell-glyph（fixGlyphsが付ける）へtransformで適用する。詳細はcell-glyph.ts参照
let cellGlyphTransform: CellGlyphTransform = identityCellGlyphTransform;
let cellGlyphMeasureCanvas: HTMLCanvasElement | null = null;

/**
 * 行ボックス上端からベースラインまでの距離を実測する。
 * 中身が空のinline-blockはベースラインが下マージン辺（＝高さ0なら自分の上端）になる
 * CSSの規定を使い、行ボックス上端からのオフセットとして読み取る。
 * フォントメトリクスから計算するより、実際のブラウザの行ボックス計算に一致する。
 */
function measureBaselineOffset(style: CSSStyleDeclaration): number {
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:absolute;top:0;left:-9999px;visibility:hidden;white-space:pre;" +
    `font-family:${style.fontFamily};font-size:${style.fontSize};line-height:${style.lineHeight};`;
  const marker = document.createElement("span");
  marker.style.cssText = "display:inline-block;width:0;height:0;";
  probe.append(document.createTextNode("█"), marker);
  document.body.appendChild(probe);
  const baseline = marker.getBoundingClientRect().top - probe.getBoundingClientRect().top;
  probe.remove();
  return baseline;
}

/**
 * █を実際にラスタライズして、インク矩形（グリフが実際に描かれる範囲）をCSSピクセルで実測する。
 * measureTextのactualBoundingBoxではなく走査で測る理由はcell-glyph.tsのmeasureInkExtent参照。
 */
function measureCellGlyphInk(
  fontSize: number,
  fontFamily: string,
): { inkAscent: number; inkDescent: number } | null {
  const dpr = window.devicePixelRatio || 1;
  // インクはfont-sizeより大きくなりうるので余裕を持った画布に描く
  const width = Math.ceil(fontSize * 3);
  const height = Math.ceil(fontSize * 4);
  const baselineY = Math.round(height * 0.75);
  const canvas = (cellGlyphMeasureCanvas ??= document.createElement("canvas"));
  canvas.width = Math.ceil(width * dpr);
  canvas.height = Math.ceil(height * dpr);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#fff";
  ctx.textBaseline = "alphabetic";
  // 同じフォント指定を渡せばフォールバックの解決結果も描画側と揃う
  ctx.font = `${fontSize}px ${fontFamily}`;
  ctx.fillText("█", fontSize, baselineY);
  let data: Uint8ClampedArray;
  try {
    data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  } catch {
    return null;
  }
  // 黒地に白で描いたので、行内の最大輝度がその行のインク被覆率になる
  // （サブピクセルアンチエイリアスでチャンネルがばらつくため3チャンネルの平均で見る）
  const coverage: number[] = [];
  for (let y = 0; y < canvas.height; y++) {
    let max = 0;
    for (let x = 0; x < canvas.width; x++) {
      const i = (y * canvas.width + x) * 4;
      const v = ((data[i] ?? 0) + (data[i + 1] ?? 0) + (data[i + 2] ?? 0)) / 3;
      if (v > max) max = v;
    }
    coverage.push(max / 255);
  }
  const ink = measureInkExtent(coverage, baselineY * dpr);
  if (!ink) return null;
  return { inkAscent: ink.inkAscent / dpr, inkDescent: ink.inkDescent / dpr };
}

/**
 * 行の高さを埋められる拡大率を、実際にラスタライズしながら探す。
 *
 * 理論値（行の高さ ÷ 等倍のインク高）で決め打ちできないのは、Windows(Chromium/DirectWrite)が
 * グリフのラスタライズ解像度(ppem)を整数へ丸めるため。font-size 13pxに1.03倍をかけても
 * ppemは13のままで、グリフの大きさが変わらず隙間が残る。
 * canvasのラスタライズもDOMと同じ丸めをするので、実測しながら上げていけば丸めの有無に
 * 関わらず「行の高さを埋められる最小の倍率」へ収束する。
 *
 * @returns 採用する倍率と、その倍率で実際に描かれるインクの上下端。埋められないならnull
 */
function findCellGlyphFill(
  fontSize: number,
  fontFamily: string,
  lineHeight: number,
): { scaleY: number; inkAscent: number; inkDescent: number } | null {
  const base = measureCellGlyphInk(fontSize, fontFamily);
  if (!base) return null;
  const baseHeight = base.inkAscent + base.inkDescent;
  if (!(baseHeight > 0)) return null;
  // 等倍で既に行の高さ以上なら拡大しない（縮小するとppemの丸めで逆に足りなくなりうる）
  if (baseHeight >= lineHeight) return { scaleY: 1, ...base };
  // 理論値から始め、足りなければフォントサイズを少しずつ上げて実測し直す
  const step = 0.25;
  const maxSize = fontSize * 2;
  for (let size = fontSize * (lineHeight / baseHeight); size <= maxSize; size += step) {
    const ink = measureCellGlyphInk(size, fontFamily);
    if (!ink) return null;
    if (ink.inkAscent + ink.inkDescent >= lineHeight) {
      return { scaleY: size / fontSize, inkAscent: ink.inkAscent, inkDescent: ink.inkDescent };
    }
  }
  return null;
}

/** フォント・フォントサイズ・行の高さが変わったときに変換を測り直す */
function updateCellGlyphTransform() {
  const style = getComputedStyle(measureEl);
  const fontSize = Number.parseFloat(style.fontSize);
  const lineHeight = Number.parseFloat(style.lineHeight);
  cellGlyphTransform = identityCellGlyphTransform;
  if (Number.isFinite(fontSize) && Number.isFinite(lineHeight)) {
    // インク矩形（グリフの実際の描画範囲）はDOMからは取れないのでcanvasで測る
    const fill = findCellGlyphFill(fontSize, style.fontFamily, lineHeight);
    if (fill) {
      cellGlyphTransform = computeCellGlyphTransform({
        lineHeight,
        baseline: measureBaselineOffset(style),
        scaleY: fill.scaleY,
        inkAscent: fill.inkAscent,
        inkDescent: fill.inkDescent,
      });
    }
  }
  const root = document.documentElement.style;
  root.setProperty("--cell-glyph-scale", `${cellGlyphTransform.scaleY}`);
  root.setProperty("--cell-glyph-shift", `${cellGlyphTransform.shiftY}px`);
}

// ---- 1セル文字のグリフ幅の実測 ----
// libghostty-vtはEast Asian Ambiguous（※ → ○ α 等）を1セルとして扱うが、CJKフォールバック
// フォントはこれらを全角幅で描く。そのままだと後続の文字とカーソル位置がずれるため、
// セル幅と一致しないグリフを持つ文字をfixGlyphsで1セル幅へ固定する。判定はコードポイントごとに
// キャッシュし、フォントかセル幅が変わったら捨てる
const cellMismatchByCp = new Map<number, boolean>();
let cellMismatchFont = "";
let cellMismatchCellWidth = 0;
let cellMismatchCanvasCtx: CanvasRenderingContext2D | null = null;

/**
 * フォントかセル幅が変わっていたら実測結果を捨てる。fixGlyphsは描画のたびに全文字を判定するため、
 * getComputedStyleを判定ごとに呼ばずセル計測のタイミングで済ませる
 */
function syncCellMismatchCache(style: CSSStyleDeclaration) {
  const font = `${style.fontSize} ${style.fontFamily}`;
  if (font === cellMismatchFont && cellWidth === cellMismatchCellWidth) return;
  cellMismatchByCp.clear();
  cellMismatchFont = font;
  cellMismatchCellWidth = cellWidth;
}

function isCellWidthMismatch(cp: number): boolean {
  // ASCIIは主フォント（等幅）のグリフなので測るまでもない
  if (cp < 0x80 || !cellMismatchFont) return false;
  const cached = cellMismatchByCp.get(cp);
  if (cached !== undefined) return cached;
  cellMismatchCanvasCtx ??= document.createElement("canvas").getContext("2d");
  let mismatch = false;
  if (cellMismatchCanvasCtx) {
    // 同じフォント指定を渡せばフォールバックの解決結果も描画側と揃う
    cellMismatchCanvasCtx.font = cellMismatchFont;
    const width = cellMismatchCanvasCtx.measureText(String.fromCodePoint(cp)).width;
    // 等幅フォント内のグリフでもサブピクセルの誤差は出るので、それより大きいずれだけを拾う
    mismatch = Math.abs(width - cellWidth) > 0.1;
  }
  cellMismatchByCp.set(cp, mismatch);
  return mismatch;
}

// ---- グリフ補正（全角文字の幅・罫線/ブロック文字のセル充填・シェード文字のベタ塗り）----
/**
 * フォーマッタ出力のテキストノードを走査して、フォント任せだと崩れる文字をspanでラップする。
 * - 全角文字: <span class="wide"> で2セル幅に強制する（フォント任せだと桁がズレるため）
 * - グリフ幅がセル幅と合わない1セル文字（※等）: <span class="narrow-fit"> で1セル幅に強制する
 * - 罫線・ブロック文字: <span class="cell-glyph"> で行の高さいっぱいに引き伸ばす
 *   （連続する分をまとめて1つのspanにするので、run内の文字送りは通常のテキストのまま）
 * - シェード文字: <span class="shade"> でグリフを隠してセル矩形を前景色の半透明で塗る
 */
function fixGlyphs(root: HTMLElement) {
  // 変換が恒等（行の高さ＝フォントのセル高）なら罫線・ブロック文字のラップは不要
  const fillCellGlyphs = !isIdentityCellGlyphTransform(cellGlyphTransform);
  // シェード文字は網掛けグリフをベタ塗りへ差し替えるのが目的なので、行の高さとは無関係に常に要る
  const needsFix = (cp: number) =>
    isWideChar(cp) ||
    isCellJoiner(cp) ||
    shadeAlphaPercent(cp) !== null ||
    (fillCellGlyphs && isCellGlyphChar(cp)) ||
    isCellWidthMismatch(cp);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node as Text).data;
    for (const ch of text) {
      if (needsFix(ch.codePointAt(0) ?? 0)) {
        targets.push(node as Text);
        break;
      }
    }
  }
  for (const node of targets) {
    const frag = document.createDocumentFragment();
    let narrow = "";
    let cellRun = "";
    let shadeRun = "";
    let shadeAlpha = 0;
    const flushNarrow = () => {
      if (!narrow) return;
      frag.appendChild(document.createTextNode(narrow));
      narrow = "";
    };
    const flushCellRun = () => {
      if (!cellRun) return;
      const span = document.createElement("span");
      span.className = "cell-glyph";
      span.textContent = cellRun;
      frag.appendChild(span);
      cellRun = "";
    };
    const flushShadeRun = () => {
      if (!shadeRun) return;
      const span = document.createElement("span");
      span.className = "shade";
      span.style.setProperty("--shade-alpha", `${shadeAlpha}%`);
      span.textContent = shadeRun;
      frag.appendChild(span);
      shadeRun = "";
    };
    // 結合文字（濁点等）やZWJで連なる絵文字は基底文字と同じspanへ入れる。別に分けると
    // .wideの2セル幅の外へはみ出し、ZWJ連結は合字にならず部品の絵文字が並んで見える
    for (const { text: ch, width } of splitCells(node.data)) {
      const cp = ch.codePointAt(0) ?? 0;
      const alpha = shadeAlphaPercent(cp);
      if (alpha !== null) {
        // 濃さが変われば別のspanへ分ける。同じ濃さが続く分は1つにまとめる
        if (alpha !== shadeAlpha) flushShadeRun();
        flushNarrow();
        flushCellRun();
        shadeAlpha = alpha;
        shadeRun += ch;
        continue;
      }
      flushShadeRun();
      if (fillCellGlyphs && isCellGlyphChar(cp)) {
        flushNarrow();
        cellRun += ch;
        continue;
      }
      flushCellRun();
      if (width === 2) {
        flushNarrow();
        const span = document.createElement("span");
        span.className = "wide";
        span.textContent = ch;
        frag.appendChild(span);
      } else if (isCellWidthMismatch(cp)) {
        flushNarrow();
        const span = document.createElement("span");
        span.className = "narrow-fit";
        span.textContent = ch;
        frag.appendChild(span);
      } else {
        narrow += ch;
      }
    }
    flushShadeRun();
    flushCellRun();
    flushNarrow();
    node.parentNode?.replaceChild(frag, node);
  }
}

// ---- ドラッグ選択中の描画保留 ----
// .termのinnerHTML差し替えは選択の起点があるテキストノードごと作り直すため、ドラッグの途中で
// 走るとChromiumが起点を.termの先頭へ寄せ、以降のドラッグが画面上端からの巨大な選択になる。
// ボタンを押している間は差し替えを止め、その間に届いたHTMLは最新の1件だけ持っておく
let selectionDragging = false;
let selectionDragStartedAt = 0;
const pendingTermHtmlByTabId = new Map<TabId, { html: string; viewportOffset: number }>();

/**
 * 保留を続ける上限。これを超えたドラッグは終了イベントの取りこぼしとみなして打ち切る。
 *
 * 選択済みテキストを掴み直すとHTML5のドラッグ&ドロップへ移行してmouseupもmousemoveも
 * 飛ばなくなるなど、押しっぱなしでないのに解除の入口へ到達しない操作がある。取りこぼすと
 * 画面の文字だけが更新されなくなり（カーソルやコピーモードのオーバーレイは別経路なので
 * 動き続ける）、次にマウスを動かすまで固まったように見える
 */
const SELECTION_DRAG_MAX_MS = 2000;

/** .termへ最後に流し込んだHTML。ポップアップの.termは別のタブで使い回すのでtabIdも控える */
const appliedTermHtmlByEl = new WeakMap<HTMLElement, { tabId: TabId; html: string }>();

function setTermHtml(
  tabId: TabId,
  termEl: HTMLElement,
  html: string,
  viewportOffset: number,
): void {
  const saved = saveTermSelection(termEl);
  const savedMenuRange = saveSelectionMenuRange(termEl);
  termEl.innerHTML = html;
  appliedTermHtmlByEl.set(termEl, { tabId, html });
  fixGlyphs(termEl);
  if (saved) restoreTermSelection(termEl, saved);
  if (savedMenuRange) restoreSelectionMenuRange(termEl, savedMenuRange);
  termLinesByTabId.delete(tabId);
  termViewportOffsetByTabId.set(tabId, viewportOffset);
  // 表示が変わればホバー中のリンクの位置もずれるので、下線を出しているときだけ取り直す
  if (linkModifierDown) refreshLinkHover();
}

interface SavedTermSelection {
  text: string;
  offsets: TextSelectionOffsets;
}

/** DOM上の範囲の端（Selectionのanchor/focus、Rangeのstart/endに相当） */
interface TermBoundary {
  node: Node;
  offset: number;
}

/** 両端が.termの中にある選択を、画面テキスト上の位置として控える */
function saveTermSelection(termEl: HTMLElement): SavedTermSelection | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return null;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  if (!anchorNode || !focusNode) return null;
  return saveTermRange(
    termEl,
    { node: anchorNode, offset: anchorOffset },
    { node: focusNode, offset: focusOffset },
  );
}

/** 両端が.termの中にある範囲を、画面テキスト上の位置として控える */
function saveTermRange(
  termEl: HTMLElement,
  anchor: TermBoundary,
  focus: TermBoundary,
): SavedTermSelection | null {
  if (!termEl.contains(anchor.node) || !termEl.contains(focus.node)) return null;
  const textOffset = ({ node, offset }: TermBoundary) => {
    const range = document.createRange();
    range.setStart(termEl, 0);
    range.setEnd(node, offset);
    return range.toString().length;
  };
  return {
    text: termEl.textContent ?? "",
    offsets: { anchor: textOffset(anchor), focus: textOffset(focus) },
  };
}

/** 画面テキスト上の位置を、それを含むテキストノードと節内の位置へ戻す */
function textBoundaryAt(termEl: HTMLElement, offset: number): TermBoundary {
  const walker = document.createTreeWalker(termEl, NodeFilter.SHOW_TEXT);
  let consumed = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = (node as Text).length;
    if (offset <= consumed + length) return { node, offset: offset - consumed };
    consumed += length;
  }
  return { node: termEl, offset: termEl.childNodes.length };
}

/** 控えた範囲を、差し替え後の.termの中の位置へ移す。範囲の文字が変わっていたらnull */
function remapTermRange(
  termEl: HTMLElement,
  saved: SavedTermSelection,
): { anchor: TermBoundary; focus: TermBoundary } | null {
  const moved = remapSelection(saved.text, termEl.textContent ?? "", saved.offsets);
  if (!moved) return null;
  return {
    anchor: textBoundaryAt(termEl, moved.anchor),
    focus: textBoundaryAt(termEl, moved.focus),
  };
}

/**
 * コピーモードへ入る。マウスで選んでいた範囲（saved）があれば、それを選んだ状態で始める。
 * 範囲は表示中のHTML上の位置なので、そのHTMLのビューポート位置を足して画面座標で送る
 */
function enterCopyMode(tabId: TabId, saved: SavedTermSelection | null): void {
  const cells = saved ? selectionCells(saved.text, saved.offsets) : null;
  const offset = termViewportOffsetByTabId.get(tabId) ?? 0;
  const selection: CopyModeInitialSelection | undefined = cells
    ? {
        anchor: { x: cells.anchor.x, y: cells.anchor.y + offset },
        cursor: { x: cells.cursor.x, y: cells.cursor.y + offset },
      }
    : undefined;
  sendMessage("enterCopyMode", { tabId, selection });
  if (!selection) return;
  // 以降はコピーモードのオーバーレイが選択を描くので、DOMの選択と二重に見えないよう消す。
  // ドラッグ選択の後はフォーカスが外れたままなので、キー入力を受けられるようIME用の欄へ戻す
  window.getSelection()?.removeAllRanges();
  imeEl.focus({ preventScroll: true });
}

function restoreTermSelection(termEl: HTMLElement, saved: SavedTermSelection): void {
  const moved = remapTermRange(termEl, saved);
  if (!moved) return;
  const { anchor, focus } = moved;
  window.getSelection()?.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
}

// ---- パレット（インデックス指定色）----
// フォーマッタのHTMLはSGRの16色・256色指定を`var(--vt-palette-N)`で出力するため、
// その定義（256色分・6KB強）を1枚のstyle要素として文書に常駐させる。bun側は内容が
// 変わったときだけ送ってくる（src/bun/index.tsのdropUnchangedPaletteCss）ので、
// ここは届いた分をそのまま流し込むだけでよい。
//
// 定義は`:root`に載るためタブ間で共有される。タブごとに別のパレットへ塗り替えられた場合
// （プログラムがOSC 4を送った場合）は最後に届いたものが全タブへ効く
const paletteStyleEl = document.createElement("style");
document.head.appendChild(paletteStyleEl);

function applyPaletteCss(css: string | null): void {
  if (css === null) return;
  paletteStyleEl.textContent = css;
}

/**
 * ドラッグ選択中は反映を保留する（保留した分はドラッグ終了時にまとめて反映する）。
 * アプリが同期出力で描画を保留している間は同じHTMLが繰り返し届くため、反映済みなら差し替えない。
 * 差し替えるたびにテキストノードが作り直され、選択を復元し直すことになるため
 */
function applyTermHtml(
  tabId: TabId,
  termEl: HTMLElement,
  html: string,
  viewportOffset: number,
  renderHeld: boolean,
): void {
  if (selectionDragging) {
    pendingTermHtmlByTabId.set(tabId, { html, viewportOffset });
    if (performance.now() - selectionDragStartedAt < SELECTION_DRAG_MAX_MS) return;
    // mouseup由来の解除と違い、選択範囲を読む他のリスナーを待つ必要が無いのでその場で流す
    selectionDragging = false;
    flushPendingTermHtml();
    return;
  }
  const applied = appliedTermHtmlByEl.get(termEl);
  if (renderHeld && applied?.tabId === tabId && applied.html === html) return;
  setTermHtml(tabId, termEl, html, viewportOffset);
}

function flushPendingTermHtml(): void {
  for (const [tabId, { html, viewportOffset }] of pendingTermHtmlByTabId) {
    const termEl = termElByTabId.get(tabId);
    if (termEl) setTermHtml(tabId, termEl, html, viewportOffset);
  }
  pendingTermHtmlByTabId.clear();
}

// ---- タイル木構造 → DOM reconciliation ----
/**
 * Boardが1つも無いワークスペースの表示。タイル木のDOMを全て片付けたうえで案内へ差し替える
 * （片付けないと、最後のBoardが閉じられた後もそのタブのDOMが残る）
 */
function renderNoBoard(): void {
  gcStale(new Set(), new Set(), new Set());
  lastLayout = null;
  lastTabNames = {};
  lastBellTabIds = new Set();
  lastAutoZoomTabIds = new Set();
  zoomedTileId = null;
  pendingZoomIn?.cancel();
  pendingClose?.cancel();
  layoutZoomedTileId = null;
  layoutBoardId = null;
  focusedTileId = null;
  currentTabId = null;
  applyPopupState(null);
  updateFocusHighlight();
  setNoBoardVisible(true);
}

function setNoBoardVisible(visible: boolean): void {
  noBoardEl.hidden = !visible;
  tileTreeEl.hidden = visible;
  if (visible) renderNoBoardContent();
}

const noBoardRoot = createMemoRoot(noBoardEl, "no-board");

function renderNoBoardContent(): void {
  const newBoardShortcut = shortcutLabelForAction("new-board");
  noBoardRoot.renderIfChanged(newBoardShortcut ?? "", () =>
    createElement(NoBoard, {
      newBoardShortcut,
      onNewBoard: () => {
        newBoardInActiveWorkspace();
        imeEl.focus({ preventScroll: true });
      },
    }),
  );
}

function renderLayout(layout: TileNode, tabs: Record<TabId, TabRenderState>): void {
  const seenTabIds = new Set<TabId>();
  const seenSplitIds = new Set<TileId>();
  const seenTileIds = new Set<TileId>();
  lastRenderedTabs = tabs;
  const rootEl = reconcile(layout, tabs, seenTabIds, seenSplitIds, seenTileIds, true);
  if (rootEl.parentElement !== tileTreeEl) {
    tileTreeEl.appendChild(rootEl);
  }
  gcStale(seenTabIds, seenSplitIds, seenTileIds);
  // Board切替で戻ってきたタブは、DOMに付け直した今が初めて正しい矩形を測れる時点
  syncAllBrowserWebviewRects();
}

/**
 * ズーム中、対象タイルを含まない枝をdisplay:noneで丸ごと隠す（`visible`を再帰の入口で最初に
 * 適用してから子を辿る）。display:noneのflex itemはレイアウト計算から除外されるため、
 * 対象を含む枝が自然に100%へ広がる（position/z-indexでの重ね合わせは行わない。z-indexだけでは
 * 背後のタイルが透けて見える・カーソルが二重に見える）。
 * visibleを子より先に確定させる理由: setTabVisible()はhidden→visible遷移時にsendResize()で
 * 実寸を測り直すが、その時点でまだ祖先がdisplay:noneのままだと0サイズを誤って測ってしまう
 * （親から先に確定させる木構造の走査なので、これは子を処理する前に済ませる必要がある）
 */
function reconcile(
  node: TileNode,
  tabs: Record<TabId, TabRenderState>,
  seenTabIds: Set<TabId>,
  seenSplitIds: Set<TileId>,
  seenTileIds: Set<TileId>,
  visible: boolean,
): HTMLElement {
  if (node.kind === "leaf") {
    seenTileIds.add(node.id);
    activeTabByTile.set(node.id, node.activeTabId);

    let tileEl = tileElByTileId.get(node.id);
    let tabBarEl: HTMLDivElement;
    let tileContentEl: HTMLDivElement;
    if (!tileEl) {
      const frag = tileTemplate.content.cloneNode(true) as DocumentFragment;
      tileEl = frag.querySelector(".tile") as HTMLElement;
      tabBarEl = tileEl.querySelector(".tab-bar") as HTMLDivElement;
      tileContentEl = tileEl.querySelector(".tile-content") as HTMLDivElement;
      tileElByTileId.set(node.id, tileEl);
      tabBarElByTileId.set(node.id, tabBarEl);
      tabBarReactRootByTileId.set(node.id, createMemoRoot(tabBarEl, `tab-bar:${node.id}`));
    } else {
      tabBarEl = tabBarElByTileId.get(node.id) as HTMLDivElement;
      tileContentEl = tileEl.querySelector(".tile-content") as HTMLDivElement;
    }
    tileEl.dataset["tileId"] = node.id;
    tileEl.style.display = visible ? "" : "none";

    tabIdsByTileId.set(node.id, [...node.tabIds]);
    node.tabIds.forEach((tabId) => {
      seenTabIds.add(tabId);
      const renderState = tabs[tabId];
      if (renderState) ensureTabContent(tabId, tileContentEl, renderState);
      setTabVisible(tabId, tabId === node.activeTabId && visible);
    });
    renderTileTabBar(node.id);

    return tileEl;
  }

  seenSplitIds.add(node.id);
  let splitEl = splitElBySplitId.get(node.id);
  // 子のDOMを作る前に判定する。片側だけが既存で、もう片側が新しいタイルなら「分割で生まれたsplit」
  const openingSide =
    !splitEl && tileAnimationEnabled && visible && layoutZoomedTileId === null
      ? splitOpeningSide(node)
      : null;
  if (!splitEl) {
    splitEl = document.createElement("div");
    splitEl.className = "split";
    splitElBySplitId.set(node.id, splitEl);
  }
  splitEl.dataset["splitId"] = node.id;
  splitEl.dataset["direction"] = node.direction;
  splitEl.style.display = visible ? "" : "none";

  const firstVisible =
    visible &&
    (layoutZoomedTileId === null || findNode(node.first, layoutZoomedTileId) !== undefined);
  const secondVisible =
    visible &&
    (layoutZoomedTileId === null || findNode(node.second, layoutZoomedTileId) !== undefined);
  const firstEl = reconcile(node.first, tabs, seenTabIds, seenSplitIds, seenTileIds, firstVisible);
  const dividerEl = getOrCreateDivider(node.id);
  const secondEl = reconcile(
    node.second,
    tabs,
    seenTabIds,
    seenSplitIds,
    seenTileIds,
    secondVisible,
  );
  dividerEl.style.display = visible && layoutZoomedTileId === null ? "" : "none";

  // ドラッグ確定後、bunのtreeが確定ratioに追いついたら以後はtree由来のratioに戻す
  if (
    pendingSplitRatio?.splitId === node.id &&
    Math.abs(node.ratio - pendingSplitRatio.ratio) < 0.001
  ) {
    pendingSplitRatio = null;
  }
  // ドラッグ中・ドラッグ確定直後（bunのratio確定待ち）はローカルのratioを保持し、
  // bunからの（まだ古い場合がある）ratioで上書きしない
  if (node.id !== draggingSplitId) {
    if (layoutZoomedTileId !== null) {
      // ズーム中は非表示側のratioに関わらず、表示側を「1 0 0%」で100%まで広げる。
      // 実機診断で確認した挙動: 非表示側があってもtree由来のratio（例: 0.45）を
      // そのままflex-growに使うと、なぜか「コンテナの45%」で頭打ちになり広がらない
      // （非表示側はflex計算から除外されるはずだが、実際にはそうならない）。
      // ズーム中はratioで分け合う相手がいないため、常に1を使えば正しく広がる
      firstEl.style.flex = firstVisible ? "1 0 0%" : "";
      secondEl.style.flex = secondVisible ? "1 0 0%" : "";
    } else {
      const ratio = pendingSplitRatio?.splitId === node.id ? pendingSplitRatio.ratio : node.ratio;
      firstEl.style.flex = `${ratio} 0 0%`;
      secondEl.style.flex = `${1 - ratio} 0 0%`;
      if (openingSide === "first") animateSplitOpen(secondEl, 1 - ratio, firstEl, ratio);
      if (openingSide === "second") animateSplitOpen(firstEl, ratio, secondEl, 1 - ratio);
    }
  }

  // 既に同じ並びで入っているならappendChildしない。appendChildは「既に子である要素」に対しても
  // 一度外して入れ直す扱いになり、毎フレーム走らせるとBlinkがその都度レイアウトを作り直す
  const children = [firstEl, dividerEl, secondEl];
  const alreadyInOrder =
    splitEl.childElementCount === children.length &&
    children.every((child, index) => splitEl.children[index] === child);
  if (!alreadyInOrder) {
    for (const child of children) splitEl.appendChild(child);
  }

  return splitEl;
}

/**
 * 新しく現れたsplitのうち、どちら側が分割で生まれたタイルか。片側が既にDOMにあり、もう片側が
 * まだ無いleafのときだけ返す。Board切替や起動直後の復元のように両側とも新しいときはnull
 */
function splitOpeningSide(node: TileSplit): "first" | "second" | null {
  const hasEl = (child: TileNode): boolean =>
    child.kind === "leaf" ? tileElByTileId.has(child.id) : splitElBySplitId.has(child.id);
  const firstExists = hasEl(node.first);
  const secondExists = hasEl(node.second);
  if (firstExists && !secondExists && node.second.kind === "leaf") return "second";
  if (secondExists && !firstExists && node.first.kind === "leaf") return "first";
  return null;
}

/**
 * 既存タイルを1から、新しいタイルを0から、それぞれ最終的なflex-growまで動かす。両者の和が
 * 常に1なので、途中も親の幅をちょうど分け合う。flexの値そのものはインラインstyleに書いたままで、
 * アニメーションはその上に重なるだけなので、途中でrenderが来て書き直されても終わりの値は変わらない。
 *
 * 途中の大きさをPTYへ送ると、新しいタイルのシェルが細い幅で起動してしまう（bunは最初のresizeを
 * PTY起動の合図にしている）。そのためアニメーション中はResizeObserverからの送信を止め、
 * 終わったときに関わるタブへ確定サイズを1回だけ送る
 */
function animateSplitOpen(
  existingEl: HTMLElement,
  existingGrow: number,
  newEl: HTMLElement,
  newGrow: number,
): void {
  // ウィンドウが裏に回っている間はアニメーションの時計が進まないことがあるので、そもそも動かさない
  if (document.hidden) return;
  const options: KeyframeAnimationOptions = { duration: TILE_ANIMATION_MS, easing: "ease-out" };
  trackTileAnimations([
    existingEl.animate([{ flexGrow: 1 }, { flexGrow: existingGrow }], options),
    newEl.animate([{ flexGrow: 0 }, { flexGrow: newGrow }], options),
  ]);
}

/**
 * タイルのアニメーションの終わりを見届け、その間ResizeObserverが見送った確定サイズを送る。
 * 戻り値は途中で打ち切る関数で、アニメーションを外し、onFinishは呼ばずに後始末だけする。
 *
 * 終わりはfinishedではなくタイマーで決める。描画が止まっているとfinishedが解決せず、
 * resizeの送信が止まったまま新しいタイルのシェルがいつまでも起動しなくなるため
 */
function trackTileAnimations(animations: Animation[], onFinish?: () => void): () => void {
  runningTileAnimations++;
  let settled = false;
  const settle = (): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    runningTileAnimations--;
    if (runningTileAnimations > 0) return;
    // 入れ子の分割が続けて走ったときは、最後の1つが終わってからまとめて確定サイズを送る
    for (const tabId of tileAnimationDeferredTabIds) {
      const tabContentEl = tabContentElByTabId.get(tabId);
      if (!tabContentEl?.isConnected || tabContentEl.style.display === "none") continue;
      sendResize(tabId);
    }
    tileAnimationDeferredTabIds.clear();
  };
  const timer = setTimeout(() => {
    for (const animation of animations) animation.finish();
    // 確定サイズを送る前に呼ぶ。onFinishの描き直しで隠れたタブへは送らずに済む
    onFinish?.();
    settle();
  }, TILE_ANIMATION_MS + 50);
  return () => {
    for (const animation of animations) animation.cancel();
    settle();
  };
}

/**
 * このrenderでreconcile()に渡す木を決める。タイルが閉じたら、閉じたタイルを畳まれる前のsplitごと
 * 残した木を返し（startに畳まれたsplit）、animateTileClose()で縮めてから本来の木で描き直す。
 * 縮めている間に届いたrenderも同じように包み直す。別のBoardへ移ったり残った側が消えたりしたら打ち切る
 */
function planCloseAnimation(
  prev: TileNode | null,
  next: TileNode,
  sameBoard: boolean,
): { layout: TileNode; start: CollapsedSplit | null } {
  if (pendingClose) {
    const kept = sameBoard ? keepCollapsedSplit(next, pendingClose.collapsed) : null;
    if (kept) return { layout: kept, start: null };
    pendingClose.cancel();
  }
  // ズーム中は閉じたタイルがそもそも見えていないか、閉じた後に残る姿が全面表示なので動かさない
  const canAnimate =
    sameBoard &&
    tileAnimationEnabled &&
    !document.hidden &&
    layoutZoomedTileId === null &&
    zoomedTileId === null;
  const collapsed = canAnimate && prev ? findCollapsedSplit(prev, next) : null;
  const kept = collapsed ? keepCollapsedSplit(next, collapsed) : null;
  return kept && collapsed ? { layout: kept, start: collapsed } : { layout: next, start: null };
}

/**
 * 閉じたタイルを0まで縮め、残った側を畳まれたsplitの全体まで広げる。間の.dividerも幅を0まで
 * 詰め、描き直して畳んだ後の姿と揃える。描き直すまでに元の比率へ戻って見えないよう、
 * 終わりの値をfill: "forwards"で保ち、描き直してから外す（ズームしていくときと同じ）
 */
function animateTileClose(collapsed: CollapsedSplit): void {
  const { split, closedSide } = collapsed;
  const closedEl = tileNodeEl(split[closedSide]);
  const keptEl = tileNodeEl(split[closedSide === "first" ? "second" : "first"]);
  const dividerEl = dividerElBySplitId.get(split.id);
  const finish = (): void => {
    pendingClose = null;
    if (lastLayout) renderLayout(lastLayout, lastRenderedTabs);
  };
  if (!closedEl || !keptEl || !dividerEl) {
    finish();
    return;
  }
  const options: KeyframeAnimationOptions = {
    duration: TILE_ANIMATION_MS,
    easing: "ease-out",
    fill: "forwards",
  };
  const closedGrow = closedSide === "first" ? split.ratio : 1 - split.ratio;
  const gap = getComputedStyle(dividerEl).flexBasis;
  const animations = [
    closedEl.animate([{ flexGrow: closedGrow }, { flexGrow: 0 }], options),
    keptEl.animate([{ flexGrow: 1 - closedGrow }, { flexGrow: 1 }], options),
    dividerEl.animate([{ flexBasis: gap }, { flexBasis: "0px" }], options),
  ];
  const cancel = trackTileAnimations(animations, () => {
    finish();
    for (const animation of animations) animation.cancel();
  });
  pendingClose = {
    collapsed,
    cancel: () => {
      pendingClose = null;
      cancel();
    },
  };
}

type ZoomAnimation = { direction: "in" | "out"; tileId: TileId };

/**
 * render()で受け取ったズーム状態から、このrenderでreconcile()に使うlayoutZoomedTileIdを決め、
 * アニメーションすべき変化ならその内容を返す。ズームしていく（in）ときはlayoutZoomedTileIdを
 * 据え置いて他のタイルを見せたまま広げ、animateZoom()が終わったときに進める
 */
function planZoomAnimation(layout: TileNode, sameBoard: boolean): ZoomAnimation | null {
  if (pendingZoomIn) {
    if (sameBoard && zoomedTileId === pendingZoomIn.tileId) return null;
    pendingZoomIn.cancel();
  }
  const prev = layoutZoomedTileId;
  const next = zoomedTileId;
  const canAnimate =
    sameBoard && tileAnimationEnabled && !document.hidden && layout.kind === "split";
  if (canAnimate && prev === null && next !== null && findNode(layout, next)) {
    return { direction: "in", tileId: next };
  }
  layoutZoomedTileId = next;
  if (canAnimate && prev !== null && next === null && findNode(layout, prev)) {
    return { direction: "out", tileId: prev };
  }
  return null;
}

/**
 * ズーム対象のタイルまでの経路にある各splitで、対象を含む側を全体まで広げる（outなら元の比率まで
 * 戻す）。分割と同じく、隣り合う2つのflex-growの和を常に1に保つ。和が1を割るとflexは空きを
 * 配り切らず、途中に隙間が残る。間の.dividerも幅を0まで詰め、隠した後の姿と揃える。
 *
 * inはreconcile()が他のタイルをまだ隠していない状態から始め、広がりきったところで
 * layoutZoomedTileIdを進めて描き直して隠す。描き直すまでに元の比率へ戻って見えないよう、
 * 終わりの値をfill: "forwards"で保ち、描き直してから外す。
 * outはreconcile()が既に元の比率で描いた上に重ねるだけなので、終われば外れてよい
 */
function animateZoom(layout: TileNode, { direction, tileId }: ZoomAnimation): void {
  const options: KeyframeAnimationOptions = {
    duration: TILE_ANIMATION_MS,
    easing: "ease-out",
    fill: direction === "in" ? "forwards" : "none",
  };
  const keyframes = (zoomedOut: Keyframe, zoomedIn: Keyframe): Keyframe[] =>
    direction === "in" ? [zoomedOut, zoomedIn] : [zoomedIn, zoomedOut];
  const animations: Animation[] = [];
  let node = layout;
  while (node.kind === "split") {
    const inFirst = findNode(node.first, tileId) !== undefined;
    const [keptNode, hiddenNode] = inFirst ? [node.first, node.second] : [node.second, node.first];
    const keptEl = tileNodeEl(keptNode);
    const hiddenEl = tileNodeEl(hiddenNode);
    const dividerEl = dividerElBySplitId.get(node.id);
    if (!keptEl || !hiddenEl || !dividerEl) break;
    const keptGrow = inFirst ? node.ratio : 1 - node.ratio;
    // 計算値はvar(--tile-gap)を解決した長さになる。0pxとの間を補間できるよう実寸で渡す
    const gap = getComputedStyle(dividerEl).flexBasis;
    animations.push(
      keptEl.animate(keyframes({ flexGrow: keptGrow }, { flexGrow: 1 }), options),
      hiddenEl.animate(keyframes({ flexGrow: 1 - keptGrow }, { flexGrow: 0 }), options),
      dividerEl.animate(keyframes({ flexBasis: gap }, { flexBasis: "0px" }), options),
    );
    node = keptNode;
  }
  if (direction === "out") {
    if (animations.length > 0) trackTileAnimations(animations);
    return;
  }
  const applyZoom = (): void => {
    pendingZoomIn = null;
    layoutZoomedTileId = tileId;
    if (lastLayout) renderLayout(lastLayout, lastRenderedTabs);
    for (const animation of animations) animation.cancel();
  };
  if (animations.length === 0) {
    applyZoom();
    return;
  }
  const cancel = trackTileAnimations(animations, applyZoom);
  pendingZoomIn = {
    tileId,
    cancel: () => {
      pendingZoomIn = null;
      cancel();
    },
  };
}

function tileNodeEl(node: TileNode): HTMLElement | undefined {
  return node.kind === "leaf" ? tileElByTileId.get(node.id) : splitElBySplitId.get(node.id);
}

function getOrCreateDivider(splitId: TileId): HTMLDivElement {
  let dividerEl = dividerElBySplitId.get(splitId);
  if (!dividerEl) {
    dividerEl = document.createElement("div");
    dividerEl.className = "divider";
    attachDividerDrag(dividerEl, splitId);
    dividerElBySplitId.set(splitId, dividerEl);
  }
  return dividerEl;
}

/**
 * tabId用の.tab-contentを種別に応じて必要なら生成する。
 * 既に存在する場合は、タブがD&D等で別タイルへ移った可能性があるため、
 * 親がtileContentElと異なっていればそこへ再appendする（種別自体は初回のrenderで固定）。
 */
function ensureTabContent(
  tabId: TabId,
  tileContentEl: HTMLDivElement,
  renderState: TabRenderState,
): void {
  const existing = tabContentElByTabId.get(tabId);
  if (existing) {
    if (existing.parentElement !== tileContentEl) {
      tileContentEl.appendChild(existing);
      // 移動先のタイルが同じ大きさだとResizeObserverが発火しないため、ここでも捨てる
      invalidateTermOffsets();
    }
    return;
  }
  if (renderState.kind === "terminal") {
    ensureTerminalTabContent(tabId, tileContentEl);
  } else {
    ensureBrowserTabContent(tabId, tileContentEl, renderState.url);
  }
}

/** ターミナルタブ用の.term/.cursorペア（.tab-content）を生成し、ResizeObserverを設置する */
function ensureTerminalTabContent(tabId: TabId, tileContentEl: HTMLDivElement): void {
  const frag = tabContentTemplate.content.cloneNode(true) as DocumentFragment;
  const tabContentEl = frag.querySelector(".tab-content") as HTMLDivElement;
  const termEl = tabContentEl.querySelector(".term") as HTMLDivElement;
  const cursorEl = tabContentEl.querySelector(".cursor") as HTMLDivElement;
  const copyOverlayEl = tabContentEl.querySelector(".copy-overlay") as HTMLDivElement;
  // ホバーボタンがマウス位置からタブを引くのに使う（.tab-contentはタイル間を移動しうるので要素に持たせる）
  tabContentEl.dataset["tabId"] = tabId;
  tabContentElByTabId.set(tabId, tabContentEl);
  termElByTabId.set(tabId, termEl);
  cursorElByTabId.set(tabId, cursorEl);
  copyOverlayElByTabId.set(tabId, copyOverlayEl);
  tileContentEl.appendChild(tabContentEl);
  // どのタブに取っ手を置くかは要素より先に届きうるため、要素ができた時点で置き直す
  hoverButtons.syncHandles();
  const ro = new ResizeObserver(() => {
    // .termのサイズが変わる＝タイル配置が動いたということなので、実寸を送るかどうかに
    // 関わらず（下のスキップ条件より先に）キャッシュした配置情報を捨てる
    invalidateTermOffsets();
    // ドラッグ中・ドラッグ確定直後（bun側のratio確定待ち）はスキップ。
    // 非アクティブタブ（display:none）はcontent-boxが0になり誤って2x2等のresizeを
    // 送ってしまうため、表示中でない限りスキップする（再表示時に正しいサイズで発火し直す）
    // タイルのアニメーション中も途中の大きさを送らず、終わったときにtrackTileAnimationsが送る
    if (draggingSplitId || pendingSplitRatio || draggingSidebar) return;
    if (tabContentEl.style.display === "none") return;
    if (runningTileAnimations > 0) {
      tileAnimationDeferredTabIds.add(tabId);
      return;
    }
    sendResize(tabId);
  });
  ro.observe(termEl);
  resizeObserverByTabId.set(tabId, ro);
}

/**
 * ブラウザタブのURL入力欄へフォーカスし、全選択して打ち替えられる状態にする。
 * 対象がブラウザタブでなければ何もしない
 */
function focusBrowserUrlInput(tabId: TabId | null): void {
  if (!tabId) return;
  const inputEl = tabContentElByTabId
    .get(tabId)
    ?.querySelector<HTMLInputElement>('.browser-toolbar input[type="text"]');
  if (!inputEl) return;
  inputEl.focus({ preventScroll: true });
  inputEl.select();
}

/**
 * 次に生成するブラウザタブのURL欄を自動フォーカスしてよい期限(performance.now()基準)。
 * 新規ブラウザタブはbunへ依頼してから描画状態のpushで返ってくるため、どのtabIdが生えるかを
 * 依頼時点では知れない。そこで「UI操作で開いた直後に生えた最初のブラウザタブ」を対象にする。
 * 期限を切るのは、タイル不在などで作成が失敗したときにフラグが残り、後からCLIで開いた
 * ブラウザタブがフォーカスを奪わないようにするため
 */
let browserUrlAutoFocusDeadlineMs = 0;

/** 依頼してから新規ブラウザタブが描画されるまでの猶予(ms)。往復のRPC1回ぶんに足る長さにしておく */
const BROWSER_URL_AUTO_FOCUS_WINDOW_MS = 2000;

/** キー転送スクリプトを入れたOOPIF。設定のホットリロードでprefixが変わったら入れ直す */
const keyForwardWebviews = new Set<WebviewTagElement>();

/**
 * OOPIFへprefixキーの転送スクリプトを入れる（browser-key-forward.ts）。
 * dom-readyはロードのたびに発火するので、ページ遷移やリロードの後も入れ直される
 */
function attachBrowserKeyForward(webviewEl: WebviewTagElement): void {
  webviewEl.on("dom-ready", () => {
    keyForwardWebviews.add(webviewEl);
    webviewEl.executeJavascript(buildBrowserKeyForwardScript(compiledKeybindings.prefix));
  });
}

function reinjectBrowserKeyForward(): void {
  const script = buildBrowserKeyForwardScript(compiledKeybindings.prefix);
  for (const webviewEl of keyForwardWebviews) {
    // Board切替などでDOMから外れたOOPIFは破棄済みなので、送らずに忘れる
    if (!webviewEl.isConnected) {
      keyForwardWebviews.delete(webviewEl);
      continue;
    }
    webviewEl.executeJavascript(script);
  }
}

/**
 * OOPIFから転送されたキーをkeybindResolverへ通す。キー転送のメッセージでなければfalseを返し、
 * 呼び出し元のhost-message処理を続けさせる。tabIdはブラウザタブから届いたときのそのタブ
 * （サイドバーのcustomViewならnull）
 */
function handleBrowserKeyForwardMessage(tabId: TabId | null, detail: unknown): boolean {
  const message = parseBrowserKeyForwardMessage(detail);
  if (!message) return false;
  if (message.kind === "reset") {
    keybindResolver.reset();
    statusBar.refreshMode();
    return true;
  }
  // ページ内のクリックはmainviewへ届かず、別タイルのブラウザタブを触ってもフォーカス中タイルが
  // 変わらない。タイル操作の対象を打鍵したタブに合わせるため、先にそのタイルへ移る
  if (tabId !== null) {
    const tileId = tileIdOfTab(tabId);
    if (tileId !== null && tileId !== focusedTileId) focusTileLocally(tileId);
  }
  const result = keybindResolver.handleKeydown(message.event);
  if (result.kind === "command") handleTileCommand(result.command);
  statusBar.refreshMode();
  return true;
}

/**
 * ブラウザタブ用の<electrobun-webview>とツールバー（戻る/進む/リロード/URL入力欄）を生成する。
 * webview本体はタイルの外の#browser-webview-layerに置き、.tab-content内の.browser-slotの矩形へ
 * syncBrowserWebviewRectで重ねる（理由はindex.cssの#browser-webview-layer）。
 * ネイティブ側はElectrobunのOverlaySyncControllerがwebview要素の矩形に追従するため、
 * ターミナルタブと異なりsendResizeは付けない。
 * sandbox/src属性はDOM追加（connectedCallback）より前に設定する必要がある。
 */
function ensureBrowserTabContent(tabId: TabId, tileContentEl: HTMLDivElement, url: string): void {
  const autoFocusUrl = performance.now() < browserUrlAutoFocusDeadlineMs;
  browserUrlAutoFocusDeadlineMs = 0;

  const tabContentEl = document.createElement("div");
  tabContentEl.className = "tab-content browser";

  // "browser-toolbar"クラス名は、tileTreeElのmousedown委譲に残る
  // target.closest(".browser-toolbar")判定を変えずに済ませるため維持する
  const toolbarEl = document.createElement("div");
  toolbarEl.className = "browser-toolbar";

  const webviewEl = document.createElement("electrobun-webview") as WebviewTagElement;
  webviewEl.setAttribute("sandbox", "");
  webviewEl.src = url;

  const toolbarRoot = createMemoRoot(toolbarEl, `browser-toolbar:${tabId}`);
  browserToolbarRootByTabId.set(tabId, toolbarRoot);
  toolbarRoot.renderOnEvent(
    createElement(BrowserToolbar, {
      webviewEl,
      initialUrl: url,
      autoFocusUrl,
      onRequestTerminalFocus: () => imeEl.focus({ preventScroll: true }),
    }),
  );

  browserDomReadyByTabId.set(tabId, false);
  // customViewをタブとして開いた場合（new-custom-view-tab）も、サイドバーと同じwindow.niwatermを
  // 使えるようにする。URL欄やページ内リンクで別のURLへ移ったらAPIの対象から外す
  let tabCustomViewId = customViewOfUrl(url)?.id ?? null;
  webviewEl.on("did-navigate", (e) => {
    const navigatedUrl = extractNavigatedUrl((e as CustomEvent).detail);
    if (!navigatedUrl) return;
    tabCustomViewId = customViewOfUrl(navigatedUrl)?.id ?? null;
    // 再起動後の復元やレイアウトの保存はbun側が持つURLで行うため
    sendMessage("browserUrlChanged", { tabId, url: navigatedUrl });
  });
  const handleDomReady = () => {
    browserDomReadyByTabId.set(tabId, true);
    // 生成直後にネイティブ側がまだ受け取れずに捨てた矩形を送り直す
    // （docs/known-issues/electrobun-webview-loses-resize-sent-before-ready.md）
    webviewEl.syncDimensions(true);
    if (tabCustomViewId) {
      injectCustomViewBridge(webviewEl, tabCustomViewId);
    }
  };
  webviewEl.on("dom-ready", handleDomReady);
  attachBrowserKeyForward(webviewEl);
  // 初回ロードのドキュメントにElectrobunのpreload（イベントブリッジ）が入らないことがあり、
  // そうなるとdom-ready等のページ発のイベントが届かず、読み込み中のまま扱われ続ける
  // （詳細: docs/known-issues/electrobun-webview-first-document-misses-preload.md）。
  // 初回のdid-navigateからしばらくdom-readyが来なければ読み込み状態を問い合わせ、
  // 返事が無ければブリッジが無いと見なして1回だけ読み込み直す
  const checkInitialLoad = () => {
    if (browserElByTabId.get(tabId) !== webviewEl || browserDomReadyByTabId.get(tabId)) return;
    const requestId = `${execJsRequestIdPrefix(tabId)}${++execJsRequestSeq}`;
    const timeoutHandle = setTimeout(() => {
      if (!execJsPendingByRequestId.delete(requestId)) return;
      if (browserElByTabId.get(tabId) !== webviewEl || browserDomReadyByTabId.get(tabId)) return;
      webviewEl.reload();
    }, DOM_READY_PROBE_TIMEOUT_MS);
    execJsPendingByRequestId.set(requestId, {
      resolve: (r) => {
        clearTimeout(timeoutHandle);
        if (browserElByTabId.get(tabId) !== webviewEl || browserDomReadyByTabId.get(tabId)) return;
        // 読み込み途中ならブリッジは生きているので、後から届くdom-readyを待つ
        if (r.ok && isDomReadyProbeLoaded(r.result, url)) handleDomReady();
      },
    });
    webviewEl.executeJavascript(buildExecBrowserJsScript(requestId, DOM_READY_PROBE_CODE));
  };
  let initialLoadWatched = false;
  webviewEl.on("did-navigate", () => {
    if (initialLoadWatched) return;
    initialLoadWatched = true;
    setTimeout(checkInitialLoad, DOM_READY_WATCHDOG_MS);
  });

  // execBrowserJsの結果送信を待ち受ける。host-message detailはbrowser-js-bridge.tsが
  // window.__electrobunEventBridge経由で送ってくる{requestId, ok, result|error}
  webviewEl.on("host-message", (e) => {
    if (handleBrowserKeyForwardMessage(tabId, (e as CustomEvent).detail)) return;
    if (
      tabCustomViewId &&
      handleCustomViewCallMessage(webviewEl, tabCustomViewId, (e as CustomEvent).detail)
    ) {
      return;
    }
    const detail = (e as CustomEvent).detail as {
      requestId?: unknown;
      ok?: unknown;
      result?: unknown;
      error?: unknown;
    } | null;
    const requestId = typeof detail?.requestId === "string" ? detail.requestId : null;
    if (!requestId) return;
    const pending = execJsPendingByRequestId.get(requestId);
    if (!pending) return;
    execJsPendingByRequestId.delete(requestId);
    pending.resolve(
      detail?.ok === true
        ? { ok: true, result: (detail as { result: unknown }).result }
        : { ok: false, error: typeof detail?.error === "string" ? detail.error : "unknown error" },
    );
  });

  const slotEl = document.createElement("div");
  slotEl.className = "browser-slot";
  tabContentEl.appendChild(toolbarEl);
  tabContentEl.appendChild(slotEl);
  tabContentElByTabId.set(tabId, tabContentEl);
  browserElByTabId.set(tabId, webviewEl);
  browserSlotElByTabId.set(tabId, slotEl);
  tileContentEl.appendChild(tabContentEl);
  // webviewはconnectedCallbackの次のフレームで矩形を読んでネイティブ側を作るので、
  // 層へ入れる前に位置を合わせておく
  syncBrowserWebviewRect(tabId);
  browserWebviewLayerEl.appendChild(webviewEl);
  browserSlotResizeObserver.observe(slotEl);
  scheduleBrowserWebviewRectPoll();
}

/** .browser-slotの今の矩形をwebview要素へ写す。slotが非表示（大きさ0）なら直前の位置に据え置く */
function syncBrowserWebviewRect(tabId: TabId): void {
  const slotEl = browserSlotElByTabId.get(tabId);
  const webviewEl = browserElByTabId.get(tabId);
  if (!slotEl || !webviewEl) return;
  const next = nextLayerRect(
    slotEl.getBoundingClientRect(),
    browserLayerRectByTabId.get(tabId) ?? null,
  );
  if (!next) return;
  browserLayerRectByTabId.set(tabId, next);
  webviewEl.style.left = `${next.left}px`;
  webviewEl.style.top = `${next.top}px`;
  webviewEl.style.width = `${next.width}px`;
  webviewEl.style.height = `${next.height}px`;
}

function syncAllBrowserWebviewRects(): void {
  for (const tabId of browserSlotElByTabId.keys()) syncBrowserWebviewRect(tabId);
}

// webview要素にはElectrobunも自前のResizeObserverを付けている。このコールバック内で大きさを
// 変えると同じフレームで向こうへ通知が積まれ、"ResizeObserver loop"の警告になるため次のフレームへ回す
const browserSlotResizeObserver = new ResizeObserver(() => {
  requestAnimationFrame(syncAllBrowserWebviewRects);
});

/**
 * slotの位置だけが動く変化（隣のタイルの分割・サイドバーの開閉・タイルのアニメーション）は
 * ResizeObserverに拾われないので、ブラウザタブがある間は短い間隔で見張る。
 * ElectrobunのOverlaySyncControllerも同じ作りで、こちらの遅れがそのまま表示の遅れに足されるため
 * あちらのバースト時の間隔に合わせる
 */
const BROWSER_WEBVIEW_RECT_POLL_MS = 50;
let browserWebviewRectPollHandle: ReturnType<typeof setTimeout> | null = null;

function scheduleBrowserWebviewRectPoll(): void {
  if (browserWebviewRectPollHandle !== null) return;
  browserWebviewRectPollHandle = setTimeout(() => {
    browserWebviewRectPollHandle = null;
    if (browserSlotElByTabId.size === 0) return;
    syncAllBrowserWebviewRects();
    scheduleBrowserWebviewRectPoll();
  }, BROWSER_WEBVIEW_RECT_POLL_MS);
}

/**
 * ブラウザタブ（OOPIF）内でcodeを実行し、host-message経由の結果を待って返す。
 * webviewId未確定・dom-ready未発火（初回ロード未完了）なら即座に失敗を返す。
 * 内部タイムアウトで必ずresolveする（外側のNiwaRPC maxRequestTimeは最終防波堤）。
 */
function execBrowserJs(
  tabId: TabId,
  code: string,
): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> {
  const webviewEl = browserElByTabId.get(tabId);
  if (!webviewEl) {
    return Promise.resolve({
      ok: false,
      error: "browser tab not found (workspace may be inactive)",
    });
  }
  if (webviewEl.webviewId == null || !browserDomReadyByTabId.get(tabId)) {
    return Promise.resolve({ ok: false, error: "browser tab has not finished loading yet" });
  }
  const requestId = `${execJsRequestIdPrefix(tabId)}${++execJsRequestSeq}`;
  return new Promise((resolve) => {
    const timeoutHandle = setTimeout(() => {
      if (execJsPendingByRequestId.delete(requestId)) {
        resolve({ ok: false, error: "browser js execution timed out" });
      }
    }, EXEC_JS_TIMEOUT_MS);
    execJsPendingByRequestId.set(requestId, {
      resolve: (r) => {
        clearTimeout(timeoutHandle);
        resolve(r);
      },
    });
    webviewEl.executeJavascript(buildExecBrowserJsScript(requestId, code));
  });
}

/**
 * ブラウザタブのURLを遷移し、次のdom-ready（またはタイムアウト）まで待って解決する
 * （Playwrightのpage.goto()同様、読み込み完了を待つ）。
 */
function browserNavigate(
  tabId: TabId,
  url: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const webviewEl = browserElByTabId.get(tabId);
  if (!webviewEl) {
    return Promise.resolve({
      ok: false,
      error: "browser tab not found (workspace may be inactive)",
    });
  }
  if (webviewEl.webviewId == null) {
    return Promise.resolve({ ok: false, error: "browser tab is not ready yet" });
  }
  const normalized = normalizeUrl(url);
  return new Promise((resolve) => {
    let settled = false;
    const onDomReady = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutHandle);
      webviewEl.off("dom-ready", onDomReady);
      resolve({ ok: true });
    };
    const timeoutHandle = setTimeout(() => {
      if (settled) return;
      settled = true;
      webviewEl.off("dom-ready", onDomReady);
      resolve({ ok: false, error: "navigation timed out waiting for page load" });
    }, NAVIGATE_LOAD_TIMEOUT_MS);
    webviewEl.on("dom-ready", onDomReady);
    webviewEl.loadURL(normalized);
  });
}

/**
 * 画面全体を覆うHTMLのオーバーレイ（コマンドパレット・各ダイアログ・ピッカー・ポップアップ）や、
 * webviewに重なりうるメニューが開いているか。ネイティブのwebview(OOPIF)は常にHTMLより手前へ描かれるため、開いている間は
 * webviewを退避させないとオーバーレイが完全に隠れる。ポップアップは枠こそ一部分だが、
 * 背面を暗くするバックドロップ（#popup）が画面全体を覆うので同じ扱いにする
 */
function htmlOverlayOpen(): boolean {
  return (
    popupVisible ||
    commandPaletteOpen ||
    confirmDialogOpen ||
    promptDialogOpen ||
    commandTemplateDialogOpen ||
    configDialogOpen ||
    workspacePickerOpen ||
    phasePickerOpen ||
    radixMenuOpen
  );
}

/**
 * オーバーレイの開閉に合わせて、webview（ブラウザタブ・サイドバーのcustomView）を出し入れする。
 * 隠すだけではマウスイベントを奪い続けるためpassthroughも併用する
 * （docs/known-issues/electrobun-hidden-webview-still-eats-mouse-events.md）
 */
function updateWebviewOverlayVisibility(): void {
  const suppressed = htmlOverlayOpen();
  for (const [tabId, browserEl] of browserElByTabId) {
    const shown = !suppressed && tabContentElByTabId.get(tabId)?.style.display !== "none";
    browserEl.toggleHidden(!shown);
    browserEl.togglePassthrough(!shown);
  }
  updateCustomViewPanelVisibility();
}

/**
 * タブの表示/非表示を切り替える。ブラウザタブはdisplay:noneだけでは
 * ネイティブOOPIFが隠れない（位置同期が0x0でスキップされ直前の位置に居座る）ため、
 * toggleHiddenも併せて呼ぶ必要がある。
 * さらにtoggleHiddenだけでは描画が消えてもマウスイベントは奪われたままで、背面に来た
 * ターミナルがクリック・ホバーに反応しなくなるため、togglePassthroughも併せて呼ぶ
 * （docs/known-issues/electrobun-hidden-webview-still-eats-mouse-events.md）。
 */
function setTabVisible(tabId: TabId, visible: boolean): void {
  const tabContentEl = tabContentElByTabId.get(tabId);
  if (tabContentEl) {
    const wasHidden = tabContentEl.style.display === "none";
    // ""に戻すことでCSS側のdisplay指定（ターミナルはblock、ブラウザは.browserのflex）に委ねる
    tabContentEl.style.display = visible ? "" : "none";
    // 非表示中に他のタブ/ウィンドウ操作でサイズが変わっても、非アクティブタブはresizeObserverの
    // コールバックがdisplay:none判定でスキップされ続けるため、再表示時に確定サイズで送り直す
    // （ドラッグ確定後にactiveTabByTile分だけ送り直すのと同じ理由。あちらは表示中のタブしか
    // 拾えないため、背面にいたタブはここで拾う必要がある）
    if (visible && wasHidden) sendResize(tabId);
  }
  const browserEl = browserElByTabId.get(tabId);
  const shown = visible && !htmlOverlayOpen();
  browserEl?.toggleHidden(!shown);
  browserEl?.togglePassthrough(!shown);
}

// ---- ポップアップ（タイルに所属しない一時的な画面。ADR 0005）----
// 中身は.tile内のターミナルと同じ.term/.cursorのDOM描画方式を流用する。DOM要素自体は
// index.htmlに静的に用意済みなので、termElByTabId/cursorElByTabIdへの登録・解除のみ行う。
// tabContentElByTabIdには登録しない（gcStaleがTile木構造由来のtabIdのみを生存対象とするため、
// 登録すると次のrenderで誤って除去されてしまう）
function setupPopupContent(tabId: TabId): void {
  currentPopupTabId = tabId;
  termElByTabId.set(tabId, popupTermEl);
  cursorElByTabId.set(tabId, popupCursorEl);
  copyOverlayElByTabId.set(tabId, popupCopyOverlayEl);
  popupResizeObserver = new ResizeObserver(() => {
    invalidateTermOffsets();
    if (!popupVisible || !currentPopupTabId) return;
    // ドラッグ中はPTYへ送らず、pointerupで確定サイズを1回だけ送る。
    // タイル側（ensureTerminalTabContent）と違いpendingPopupGeometryはガードに含めない。
    // タイルはbunの古いratioでflexが巻き戻るためpendingの間も抑制が要るが、popupは
    // pending中もapplyPopupStateがpendingの値を書き続けるのでDOMが巻き戻らない。
    // 含めると、確定メッセージが届かなかった場合にresize送信が永久に止まる副作用だけが残る
    if (draggingPopup) return;
    sendResize(currentPopupTabId);
  });
  popupResizeObserver.observe(popupTermEl);
}

function teardownPopupContent(): void {
  if (!currentPopupTabId) return;
  pendingPopupGeometry = null;
  popupResizeObserver?.disconnect();
  popupResizeObserver = null;
  // 昇格（promote）時はrenderLayout()が先に走り、同じtabIdへ新しい.term/.cursorを
  // 登録し直している可能性がある（ensureTabContentはtabContentElByTabIdに未登録のpopup分を
  // 「新規タブ」とみなし、termElByTabId/cursorElByTabIdを上書きするため）。
  // まだpopup自身のDOM要素を指している場合のみ削除し、昇格済みの正しい登録は残す
  if (termElByTabId.get(currentPopupTabId) === popupTermEl) {
    termElByTabId.delete(currentPopupTabId);
    termLinesByTabId.delete(currentPopupTabId);
    termViewportOffsetByTabId.delete(currentPopupTabId);
  }
  if (cursorElByTabId.get(currentPopupTabId) === popupCursorEl) {
    cursorElByTabId.delete(currentPopupTabId);
  }
  if (copyOverlayElByTabId.get(currentPopupTabId) === popupCopyOverlayEl) {
    copyOverlayElByTabId.delete(currentPopupTabId);
    copyModeTabIds.delete(currentPopupTabId);
    copyModeSearchTabIds.delete(currentPopupTabId);
  }
  // 昇格後（tabContentElByTabIdへ通常タブとして登録済み）はスクロール状態をリセットすべきでない
  if (!tabContentElByTabId.has(currentPopupTabId)) {
    wheelAccumPxByTabId.delete(currentPopupTabId);
    wheelAccumPxXByTabId.delete(currentPopupTabId);
    mouseTrackingByTabId.delete(currentPopupTabId);
  }
  popupTermEl.innerHTML = "";
  appliedTermHtmlByEl.delete(popupTermEl);
  clearKittyGraphics(popupTermEl);
  currentPopupTabId = null;
}

/**
 * ポップアップ枠の位置・サイズをインラインstyleへ反映する。
 * 位置を与えるときは、CSS側の中央寄せ（inset:0 + margin:auto）を必ず同時に解除する。
 * right/bottomが0のまま残ると過剰制約になり、autoマージンが再び中央へ寄せ戻してしまうため、
 * 5項目を常にまとめて書く
 */
function applyPopupBoxStyle(g: { x?: number; y?: number; width?: number; height?: number }): void {
  // 未指定時は空文字列に戻しCSS側の既定値（中央・80%）を使う
  popupBoxEl.style.width = g.width !== undefined ? `${g.width}%` : "";
  popupBoxEl.style.height = g.height !== undefined ? `${g.height}%` : "";
  const positioned = g.x !== undefined && g.y !== undefined;
  popupBoxEl.style.left = positioned ? `${g.x}%` : "";
  popupBoxEl.style.top = positioned ? `${g.y}%` : "";
  popupBoxEl.style.right = positioned ? "auto" : "";
  popupBoxEl.style.bottom = positioned ? "auto" : "";
  popupBoxEl.style.margin = positioned ? "0" : "";
}

/**
 * bun側が確定値に追いついたかの判定。送信前にwebview側もclampPopupGeometryを通しているため
 * bun側のクランプは恒等変換になり値はそのまま戻るが、JSONの往復を考えて微小な誤差は許容する
 */
function popupGeometryReached(state: PopupRenderState, pending: PopupGeometry): boolean {
  const near = (a: number | undefined, b: number): boolean =>
    a !== undefined && Math.abs(a - b) < 1e-6;
  return (
    near(state.x, pending.x) &&
    near(state.y, pending.y) &&
    near(state.width, pending.width) &&
    near(state.height, pending.height)
  );
}

/**
 * bunから届いたポップアップのメタ情報をDOM側へ反映する。HTML本体はp.workspace.tabs経由の
 * 既存のterminalタブ更新ループが（termElByTabIdへ登録済みなら）自動的に流し込むためここでは扱わない
 */
function applyPopupState(popup: PopupRenderState | null): void {
  // ドラッグ中に閉じる・昇格する・別ワークスペースへ移る・最小化されると、掴んでいる枠自体が
  // 消えるか無効になる。styleの適用より前に中断しないと、draggingPopupガードで下の適用が
  // 丸ごとスキップされてローカルの値が残り続ける
  if (draggingPopup && (!popup || popup.tabId !== currentPopupTabId || !popup.visible)) {
    cancelPopupDrag?.();
  }
  // 別のポップアップへ入れ替わったら、前のポップアップ宛ての確定待ちは捨てる
  if (!popup || popup.tabId !== currentPopupTabId) pendingPopupGeometry = null;

  if (!popup) {
    const wasVisible = popupVisible;
    popupVisible = false;
    popupEl.hidden = true;
    teardownPopupContent();
    if (wasVisible) updateWebviewOverlayVisibility();
    return;
  }
  if (currentPopupTabId !== popup.tabId) {
    teardownPopupContent();
    setupPopupContent(popup.tabId);
  }
  const becameVisible = popup.visible && !popupVisible;
  const visibilityChanged = popup.visible !== popupVisible;
  popupVisible = popup.visible;
  popupEl.hidden = !popup.visible;
  if (visibilityChanged) updateWebviewOverlayVisibility();
  // ツールバーの最小化ボタンで隠すとmouseleaveが来ないまま消えるため、次に開いたとき
  // マウスが上端に無くてもツールバーが出たままになる
  if (!popup.visible) setPopupToolbarRevealed(false);
  // ドラッグ中はローカルで直接styleを書いているので、bun由来の（まだ古い）値で上書きしない
  if (!draggingPopup) {
    if (pendingPopupGeometry && popupGeometryReached(popup, pendingPopupGeometry)) {
      pendingPopupGeometry = null;
    }
    applyPopupBoxStyle(pendingPopupGeometry ?? popup);
  }
  // 再表示直後は確定サイズを送り直す（非表示中はResizeObserverが動いてもスキップしているため。setTabVisibleと同じ理由）。
  // ドラッグ中は送らず、pointerupで確定サイズを1回だけ送る
  if (popup.visible && !draggingPopup) sendResize(popup.tabId);
  // 開く・再表示のタイミングでキー入力の受け口(imeEl)へ明示的にフォーカスを移す。
  // これが無いと、開いた直後は一度マウスでクリックするまでキー入力が届かない
  // （これが無いとフォーカスはpopupEl.mousedownリスナー経由でしか移らない）
  if (becameVisible) imeEl.focus({ preventScroll: true });
}

/** 開いていなければ新規に開き、開いていれば表示⇔非表示を切り替える */
function togglePopup(): void {
  if (currentPopupTabId) {
    sendMessage("togglePopupVisibility");
  } else {
    sendMessage("openPopup");
  }
}

popupEl.addEventListener("mousedown", () => {
  if (!currentPopupTabId) return;
  currentTabId = currentPopupTabId;
  imeEl.focus({ preventScroll: true });
});

/** クリック/キー操作でのタブ切替をローカルへ即時反映する（次のrenderを待たず入力送信先を切り替えるため） */
function setActiveTabLocally(tileId: TileId, tabId: TabId): void {
  const previousActive = activeTabByTile.get(tileId);
  if (previousActive === tabId) return;
  activeTabByTile.set(tileId, tabId);
  if (previousActive) setTabVisible(previousActive, false);
  setTabVisible(tabId, true);
  renderTileTabBar(tileId);
}

/**
 * tileIdのタブバーReact rootへ最新propsで再renderする。lastLayoutから対象leafを都度引く。
 *
 * **propsが前回と同じなら`root.render()`自体を呼ばない。** reconcile()がこれをrenderメッセージの
 * たびに（＝ターミナルが出力するたび、最大60fps × タイル数）呼ぶため、無条件にrenderすると
 * rendererプロセスのメモリがJSヒープ外（Blink側）へ積み上がって解放されない。Windowsでは
 * 約5MB/秒増え続け、数時間でWebView2 rendererがOOMクラッシュしてウィンドウが真っ白になる
 * （DOMノード数もJSヒープも横ばいのまま増えるので、JS側からは見えないリーク）。
 * タブバーの内容はタブの増減・改名・切替でしか変わらないので、その変化だけをキーで見る。
 */
function renderTileTabBar(tileId: TileId): void {
  const root = tabBarReactRootByTileId.get(tileId);
  if (!root || !lastLayout) return;
  const leaf = findNode(lastLayout, tileId);
  if (!leaf || leaf.kind !== "leaf") return;
  const tabs = leaf.tabIds.map((tabId, index) => ({
    tabId,
    label: lastTabNames[tabId] || String(index + 1),
    bell: lastBellTabIds.has(tabId),
    autoZoom: lastAutoZoomTabIds.has(tabId),
  }));
  const zoomed = zoomedTileId === tileId;
  const newTabShortcut = shortcutLabelForAction("new-tab");
  const newBrowserTabShortcut = shortcutLabelForAction("new-browser-tab");
  let key = `${shellProfilesVersion}\u0000${newTabShortcut}\u0000${newBrowserTabShortcut}\u0000${leaf.activeTabId}\u0000${zoomed}`;
  for (const tab of tabs) {
    key += `\u0000${tab.tabId}\u0001${tab.label}\u0001${tab.bell}\u0001${tab.autoZoom}`;
  }
  root.renderIfChanged(key, () =>
    createElement(TileTabBar, {
      tileId,
      tabs,
      activeTabId: leaf.activeTabId,
      zoomed,
      shellProfiles,
      newTabShortcut,
      newBrowserTabShortcut,
      onSelectTab: (tabId) => {
        switchToTab(tileId, tabId);
        imeEl.focus({ preventScroll: true });
      },
      onCloseTab: (tabId) => {
        sendMessage("closeTab", { tileId, tabId });
        imeEl.focus({ preventScroll: true });
      },
      onAddTab: () => {
        focusTileLocally(tileId);
        sendMessage("newTab", { tileId });
        imeEl.focus({ preventScroll: true });
      },
      onAddTabWithProfile: (shellProfileId) => {
        focusTileLocally(tileId);
        sendMessage("newTab", shellProfileId ? { tileId, shellProfileId } : { tileId });
        imeEl.focus({ preventScroll: true });
      },
      onAddBrowserTab: () => {
        focusTileLocally(tileId);
        browserUrlAutoFocusDeadlineMs = performance.now() + BROWSER_URL_AUTO_FOCUS_WINDOW_MS;
        sendMessage("newBrowserTab", { tileId });
      },
      onRequestTerminalFocus: () => imeEl.focus({ preventScroll: true }),
      onRenameTab: renameSidebarTab,
      onToggleZoom: () => {
        focusTileLocally(tileId);
        sendMessage("toggleZoomTile", { tileId });
      },
      onSetAutoZoom: (tabId, enabled) => {
        sendMessage("setTabAutoZoom", { tabId, enabled });
      },
      onInteractiveChange: (active: boolean) => {
        if (active) tabBarPinnedTileIds.add(tileId);
        else tabBarPinnedTileIds.delete(tileId);
        syncTabBarReveal();
      },
    }),
  );
  updateTabBarOverlay(tileId);
}

// ---- タブが1つだけのタイルのタブバー（オーバーレイ表示。appearance.tabBar === "auto"）----
// 1行分の高さをターミナルへ譲り、タイル上端へマウスが入っている間だけ重ねて出す。
// タブが2つ以上あるタイルは識別のためにタブバーが常に要るので対象外。
// ブラウザタブも対象外にする: ネイティブのオーバーレイ(OOPIF)がHTMLより手前に描かれるため
// 重ねても見えず、マウスイベントも奪われてホバーを拾えない
// （docs/known-issues/electrobun-hidden-webview-still-eats-mouse-events.md）。

/** そのタイルのタブバーを重ね置きにするか決め、.overlayを付け外しする */
/** タブバーを重ね置き（高さを取らない）にするか。画面に出ていないBoardの実測でも同じ判定を使う */
function isTabBarOverlaid(tabCount: number, activeTabIsBrowser: boolean): boolean {
  return tabBarMode === "auto" && tabCount === 1 && !activeTabIsBrowser;
}

function updateTabBarOverlay(tileId: TileId): void {
  const barEl = tabBarElByTileId.get(tileId);
  if (!barEl) return;
  const activeTabId = activeTabByTile.get(tileId);
  const overlay =
    activeTabId !== undefined &&
    isTabBarOverlaid(tabIdsByTileId.get(tileId)?.length ?? 0, browserElByTabId.has(activeTabId));
  barEl.classList.toggle("overlay", overlay);
  // 上辺のホバーボタンをバーの下へずらすための印（index.css参照）。
  // 重ね置きのバーと上辺の呼び出し帯は同じ場所にあり、両方が同時に出る
  tileElByTileId.get(tileId)?.classList.toggle("tab-bar-overlay", overlay);
  syncTabBarReveal();
}

/** マウス位置・ピン状態から、オーバーレイ表示のタブバーの見え方を揃え直す */
function syncTabBarReveal(): void {
  for (const [tileId, barEl] of tabBarElByTileId) {
    if (!barEl.classList.contains("overlay")) {
      barEl.classList.remove("revealed");
      continue;
    }
    barEl.classList.toggle(
      "revealed",
      tileId === hoveredTabBarTileId || tabBarPinnedTileIds.has(tileId),
    );
  }
}

/**
 * オーバーレイのタブバーを呼び出すタイル上端からの距離(px)。バー1本分(29px)ではなく極細にする:
 * 出たバーはマウスを受け取る側に回るため、帯をバーと同じ高さにするとターミナル1行目の
 * クリック・選択・マウスレポートがバーに吸われてしまう。タイル自身のpadding（--tile-inset）も
 * この帯に含まれる
 */
const TAB_BAR_REVEAL_EDGE_PX = 4;

/**
 * マウスがタイル上端の呼び出し帯に入ったか、または出ているバーの上にいるかを見る
 * （後者が無いと、バーへ手を伸ばした瞬間に帯から出て引っ込んでしまう）。
 * getBoundingClientRectはレイアウトを強制するため、重ね置きのタブバーを持つタイルの上でだけ読む
 */
document.addEventListener("mousemove", (e) => {
  const target = e.target instanceof Element ? e.target : null;
  const tileEl = target?.closest(".tile");
  const tileId = tileEl instanceof HTMLElement ? tileEl.dataset["tileId"] : undefined;
  let hovered: TileId | null = null;
  if (tileEl && tileId !== undefined) {
    const barEl = tabBarElByTileId.get(tileId);
    if (barEl?.classList.contains("overlay")) {
      if (target?.closest(".tab-bar") === barEl) {
        hovered = tileId;
      } else {
        const offsetY = e.clientY - tileEl.getBoundingClientRect().top;
        if (offsetY >= 0 && offsetY <= TAB_BAR_REVEAL_EDGE_PX) hovered = tileId;
      }
    }
  }
  if (hovered === hoveredTabBarTileId) return;
  hoveredTabBarTileId = hovered;
  syncTabBarReveal();
});

// ウィンドウの外へ抜けるとmousemoveが来なくなり、出したままのバーが残る
document.documentElement.addEventListener("mouseleave", () => {
  if (hoveredTabBarTileId === null) return;
  hoveredTabBarTileId = null;
  syncTabBarReveal();
});

/** 前回登場したが今回登場しなかったtab/split/tileの後始末（DOM除去・ResizeObserver停止） */
function gcStale(
  seenTabIds: Set<TabId>,
  seenSplitIds: Set<TileId>,
  seenTileIds: Set<TileId>,
): void {
  // 個別に閉じられたタブ（タイル自体は生存）の後始末。.tab-content単位で除去し、
  // 同じタイルに残る他のタブには影響しない。ブラウザタブのwebviewは.remove()で
  // disconnectedCallbackが発火し、ネイティブ側リソースも解放される
  for (const tabId of tabContentElByTabId.keys()) {
    if (seenTabIds.has(tabId)) continue;
    // 別のBoard・ワークスペースにいるだけのブラウザタブは、webviewを残したまま隠して
    // .tab-contentだけ外す。戻ってきたらensureTabContentが元の要素を付け直す
    if (liveBrowserTabIds.has(tabId) && browserElByTabId.has(tabId)) {
      setTabVisible(tabId, false);
      tabContentElByTabId.get(tabId)?.remove();
      continue;
    }
    resizeObserverByTabId.get(tabId)?.disconnect();
    resizeObserverByTabId.delete(tabId);
    resizeSentTabIds.delete(tabId);
    tabContentElByTabId.get(tabId)?.remove();
    tabContentElByTabId.delete(tabId);
    termElByTabId.delete(tabId);
    termLinesByTabId.delete(tabId);
    termViewportOffsetByTabId.delete(tabId);
    termOffsetByTabId.delete(tabId);
    cursorElByTabId.delete(tabId);
    copyOverlayElByTabId.delete(tabId);
    copyModeTabIds.delete(tabId);
    copyModeSearchTabIds.delete(tabId);
    wheelAccumPxByTabId.delete(tabId);
    wheelAccumPxXByTabId.delete(tabId);
    mouseTrackingByTabId.delete(tabId);
    browserElByTabId.get(tabId)?.remove();
    browserElByTabId.delete(tabId);
    const slotEl = browserSlotElByTabId.get(tabId);
    if (slotEl) browserSlotResizeObserver.unobserve(slotEl);
    browserSlotElByTabId.delete(tabId);
    browserLayerRectByTabId.delete(tabId);
    browserDomReadyByTabId.delete(tabId);
    browserToolbarRootByTabId.get(tabId)?.unmount();
    browserToolbarRootByTabId.delete(tabId);
    const pendingPrefix = execJsRequestIdPrefix(tabId);
    for (const [requestId, pending] of execJsPendingByRequestId) {
      if (!requestId.startsWith(pendingPrefix)) continue;
      execJsPendingByRequestId.delete(requestId);
      pending.resolve({ ok: false, error: "browser tab was closed" });
    }
  }
  // タイルごと閉じられた場合の後始末（配下のタブは上のループで既に個別除去済み）
  for (const [tileId, tileEl] of tileElByTileId) {
    if (seenTileIds.has(tileId)) continue;
    tabBarReactRootByTileId.get(tileId)?.unmount();
    tabBarReactRootByTileId.delete(tileId);
    tileEl.remove();
    tileElByTileId.delete(tileId);
    tabBarElByTileId.delete(tileId);
    tabBarPinnedTileIds.delete(tileId);
    if (hoveredTabBarTileId === tileId) hoveredTabBarTileId = null;
  }
  for (const [splitId, splitEl] of splitElBySplitId) {
    if (seenSplitIds.has(splitId)) continue;
    splitEl.remove();
    splitElBySplitId.delete(splitId);
    dividerElBySplitId.get(splitId)?.remove();
    dividerElBySplitId.delete(splitId);
  }
  for (const tileId of activeTabByTile.keys()) {
    if (!seenTileIds.has(tileId)) activeTabByTile.delete(tileId);
  }
  for (const tileId of tabIdsByTileId.keys()) {
    if (!seenTileIds.has(tileId)) tabIdsByTileId.delete(tileId);
  }
}

// ---- サイドバー: ワークスペース＋タブのフラット一覧 → DOM reconciliation ----
// タイル木のreconcileとは別系統のMap・gcを使う（全ワークスペースを描画するため）
function renderSidebar(
  workspaces: WorkspaceListEntry[],
  currentActiveWorkspaceId: WorkspaceId | null,
): void {
  // renderTileTabBarと同じ理由で、内容が変わらないrenderは省く。
  // buildSidebarWorkspaceItemsは引数だけで決まる純関数なので、入力側をキーにすれば足りる
  const key = `${sidebarConfigVersion}\u0000${currentActiveWorkspaceId}\u0000${JSON.stringify(workspaces)}`;
  sidebarWorkspaceListRoot.renderIfChanged(key, () =>
    createElement(SidebarWorkspaceList, {
      workspaces: buildSidebarWorkspaceItems(
        workspaces,
        currentActiveWorkspaceId,
        boardPhases,
        boardStatusItems,
      ),
      boardPhases,
      onSetBoardPhase: setSidebarBoardPhase,
      onSetBoardResume: (boardId, resume) => sendMessage("setBoardResume", { boardId, resume }),
      onSelectWorkspaceHeader: activateSidebarWorkspace,
      onSelectBoard: activateSidebarBoard,
      onSelectPopup: activateSidebarPopup,
      onRenameBoard: renameSidebarBoard,
      onRenameWorkspace: renameSidebarWorkspace,
      onCloseBoard: closeSidebarBoard,
      onNewBoard: (workspaceId) => sendMessage("newBoard", { workspaceId }),
      onNewWorkspace: () => sendMessage("newWorkspace"),
      onCloseWorkspace: closeSidebarWorkspace,
      onRequestBoardLayouts: requestSidebarBoardLayouts,
      onApplyBoardLayout: applySidebarBoardLayout,
      onClearBoardStartup: clearSidebarBoardStartup,
      onSetBoardWorktree: openSetBoardWorktreeDialog,
      onRemoveBoardWorktree: confirmRemoveBoardWorktree,
      onMoveWorkspace: moveSidebarWorkspace,
      onMoveBoard: moveSidebarBoard,
      onMoveBoardToWorkspace: requestMoveBoardToWorkspace,
    }),
  );
}

/** サイドバーの右クリックからの作業フェーズの切り替え。nullは解除 */
function setSidebarBoardPhase(boardId: BoardId, phase: string | null): void {
  sendMessage("setBoardPhase", { boardId, phase });
  imeEl.focus({ preventScroll: true });
}

/** サイドバーのワークスペース見出しクリック。既にアクティブなワークスペースなら何もしない */
function activateSidebarWorkspace(workspaceId: WorkspaceId): void {
  if (workspaceId === activeWorkspaceId) return;
  sendMessage("switchWorkspace", { workspaceId });
  imeEl.focus({ preventScroll: true });
}

/**
 * サイドバーのBoard行クリック。非アクティブワークスペースなら先に切り替える。
 * タブ切替と異なりローカル即時反映は持たず、switchBoard結果は次のrenderブロードキャストを待つ
 * （Board切替はタイル木そのものが入れ替わるため、DOM側の先行更新は行わない）
 */
function activateSidebarBoard(workspaceId: WorkspaceId, boardId: BoardId): void {
  if (workspaceId !== activeWorkspaceId) {
    sendMessage("switchWorkspace", { workspaceId });
  }
  sendMessage("switchBoard", { boardId });
  imeEl.focus({ preventScroll: true });
}

/**
 * サイドバーのD&Dによるワークスペース並び替え。挿入先の計算はSidebarWorkspaceList側が済ませており、
 * ここでは0始まりのtoIndexをそのまま送る（範囲外のクランプはbun側の責務）
 */
function moveSidebarWorkspace(workspaceId: WorkspaceId, toIndex: number): void {
  sendMessage("moveWorkspace", { workspaceId, toIndex });
  imeEl.focus({ preventScroll: true });
}

/**
 * サイドバーのD&DによるBoard並び替え。挿入先の計算はSidebarWorkspaceList側が済ませており、
 * ここでは所属ワークスペース内の0始まりのtoIndexをそのまま送る（範囲外のクランプはbun側の責務）
 */
function moveSidebarBoard(boardId: BoardId, toIndex: number): void {
  sendMessage("moveBoard", { boardId, toIndex });
  imeEl.focus({ preventScroll: true });
}

/**
 * Boardの別ワークスペースへの移動要求。サイドバーのD&Dと移動先ピッカーの共通の出口。
 * toIndexは移動先ワークスペース内の0始まりの挿入位置で、省略時は末尾（ピッカー経由は
 * 「どの行の間か」という文脈が無いため省略する）。
 * 移動元は最後のBoardを失ってもBoard 0個のまま残るため、確認は挟まない
 */
function requestMoveBoardToWorkspace(
  boardId: BoardId,
  workspaceId: WorkspaceId,
  toIndex?: number,
): void {
  const source = lastWorkspaces.find((w) => w.boards.some((b) => b.boardId === boardId));
  if (!source || source.workspaceId === workspaceId) return;
  sendMessage("moveBoardToWorkspace", {
    boardId,
    workspaceId,
    ...(toIndex !== undefined ? { toIndex } : {}),
  });
  imeEl.focus({ preventScroll: true });
}

/**
 * キーバインド・コマンドパレットからのアクティブBoardの移動。移動先はピッカーで選ぶ
 * （サイドバーの表示状態に依存しないよう、名前変更と同じくダイアログで受ける）。
 * 自分が今いるワークスペースは移動先の候補から外す
 */
function openMoveActiveBoardToWorkspacePicker(): void {
  const boardId = activeBoardId;
  if (!boardId) return;
  const sourceIndex = lastWorkspaces.findIndex((w) => w.workspaceId === activeWorkspaceId);
  const source = sourceIndex >= 0 ? lastWorkspaces[sourceIndex] : undefined;
  const boardIndex = source?.boards.findIndex((b) => b.boardId === boardId) ?? -1;
  if (!source || boardIndex === -1) return;
  const items = lastWorkspaces.flatMap<WorkspacePickerItem>((workspace, index) =>
    workspace.workspaceId === source.workspaceId
      ? []
      : [
          {
            workspaceId: workspace.workspaceId,
            label: workspaceLabel(workspace, index),
            boardCount: workspace.boards.length,
          },
        ],
  );
  openWorkspacePicker(
    `Board「${boardLabel(source.boards[boardIndex], boardIndex)}」の移動先`,
    items,
    (workspaceId) => requestMoveBoardToWorkspace(boardId, workspaceId),
  );
}

/** サイドバーからのBoard名変更。空文字列を送るとbun側で自動名（board.naming）へ戻る */
function renameSidebarBoard(boardId: BoardId, name: string): void {
  sendMessage("renameBoard", { boardId, name });
  imeEl.focus({ preventScroll: true });
}

/**
 * サイドバーからのBoard削除。Board内の全タイル・全タブのPTYがまとめて落ちる破壊的操作なので、
 * タブ再起動と同じ確認ダイアログを挟む。ワークスペースが1つだけのときの最後の1つはbun側が閉じない
 * （SidebarWorkspaceList側でもメニュー項目を無効化しているので、ここには来ない想定）
 */
function closeSidebarBoard(boardId: BoardId, name: string): void {
  openConfirmDialog(
    `Board「${name}」を削除しますか？`,
    "実行中のプロセスは強制終了されます。",
    () => {
      sendMessage("closeBoard", { boardId });
    },
  );
}

/**
 * サイドバーからのワークスペース削除。中の全Board・全タブのPTYがまとめて落ちるため
 * Board削除と同じ確認ダイアログを挟む。最後の1つはbun側が閉じない
 * （SidebarWorkspaceList側でもメニュー項目を無効化しているので、ここには来ない想定）
 */
function closeSidebarWorkspace(workspaceId: WorkspaceId, name: string): void {
  openConfirmDialog(
    `ワークスペース「${name}」を削除しますか？`,
    "中のBoardごと閉じられ、実行中のプロセスは強制終了されます。",
    () => {
      sendMessage("closeWorkspace", { workspaceId });
    },
  );
}

/**
 * 起動時レイアウトのサブメニューを開いたときのプリセット一覧取得。プロジェクトローカルの
 * プリセットはbun側が対象Boardのcwdから解決するため、ここではboardIdを渡すだけでよい
 */
async function requestSidebarBoardLayouts(boardId: BoardId): Promise<LayoutListEntry[]> {
  const result = await rpc.request.listBoardLayouts({ boardId });
  return result.layouts;
}

/**
 * サイドバーで選んだレイアウトプリセットの適用。Board内の既存タブ・PTYがすべて閉じられる
 * 破壊的操作なので、Board削除と同じ確認ダイアログを挟む。
 *
 * さらにプロジェクトローカル由来のプリセットは、起動時レイアウトへの紐づけによって以後
 * アプリを起動するたびにそのリポジトリの.niwaterm/config.tsが評価され、プリセットのcommandが
 * 実行されることになる。CLIはtrust確認と破壊的確認を2回に分けて聞くが（layout-trust.ts）、
 * GUIでモーダルを2枚続けるより1枚へまとめた方が読み飛ばされにくいため、文面を合わせて出す
 */
function applySidebarBoardLayout(request: SidebarApplyLayoutRequest): void {
  // trustはユーザーが実際に同意したときだけ付ける。ここで一律に付けると、webview側が
  // グローバル由来だと思ったプリセットをbun側がプロジェクトローカルと解決した場合に
  // 確認なしで通ってしまう（その食い違いはbun側のゲートで弾かれるべきもの）
  const send = (trust: boolean) =>
    sendMessage("applyBoardLayout", {
      boardId: request.boardId,
      preset: request.preset,
      ...(trust ? { trust } : {}),
    });
  const destructive = `${request.boardLabel}の既存タブ・プロセスはすべて閉じられます。次回の起動時もこのプリセットで組み直します。`;
  if (!request.projectRoot) {
    openConfirmDialog(`レイアウト「${request.preset}」を適用しますか？`, destructive, () =>
      send(false),
    );
    return;
  }
  openConfirmDialog(
    `レイアウト「${request.preset}」を適用しますか？`,
    `${destructive}このプリセットは ${request.projectRoot}/.niwaterm/config.ts で定義されているため、起動のたびにこのファイルが評価され、プリセットのcommandが実行されます。信頼できるリポジトリでのみ許可してください。`,
    () => send(true),
  );
}

/**
 * サイドバーからの起動時レイアウトの紐づけ解除。今のレイアウトはそのまま残り、次回起動時に
 * 保存した骨格を復元する既定の挙動へ戻るだけなので確認は挟まない
 */
function clearSidebarBoardStartup(boardId: BoardId): void {
  sendMessage("clearBoardStartup", { boardId });
}

/**
 * アクティブなBoardと、サイドバーと同じ表示ラベル・今付いているフェーズ。
 * Boardが1つも無いワークスペースならnull
 */
function activeBoardWithLabel(): {
  boardId: BoardId;
  label: string;
  phase: string | null;
} | null {
  const boardId = activeBoardId;
  if (!boardId) return null;
  const workspace = lastWorkspaces.find((w) => w.workspaceId === activeWorkspaceId);
  const index = workspace?.boards.findIndex((b) => b.boardId === boardId) ?? -1;
  const board = index >= 0 ? workspace?.boards[index] : undefined;
  if (!board) return null;
  return { boardId, label: boardLabel(board, index), phase: board.phase };
}

/**
 * キーバインド・コマンドパレットからのアクティブBoardのフェーズ変更。候補はピッカーで選ぶ
 * （名前変更・移動先選びと同じく、サイドバーの表示状態に依存せずキーボードだけで完結させる）。
 * 候補から消えた文字列が付いている場合もピッカーへ渡し、今の状態が読み取れる状態を保つ
 */
function openSetActiveBoardPhasePicker(): void {
  const active = activeBoardWithLabel();
  if (!active) return;
  const { boardId } = active;
  openPhasePicker(
    `Board「${active.label}」のフェーズ`,
    active.phase === null ? null : resolveBoardPhase(boardPhases, active.phase),
    (phase) => sendMessage("setBoardPhase", { boardId, phase }),
  );
}

/** アクティブなワークスペースとサイドバーと同じ表示ラベル。render到達前はnull */
function activeWorkspaceWithLabel(): { workspaceId: WorkspaceId; label: string } | null {
  const index = lastWorkspaces.findIndex((w) => w.workspaceId === activeWorkspaceId);
  const workspace = index >= 0 ? lastWorkspaces[index] : undefined;
  if (!workspace) return null;
  return { workspaceId: workspace.workspaceId, label: workspaceLabel(workspace, index) };
}

/** キーバインド・コマンドパレットからのアクティブワークスペースへのBoard追加 */
function newBoardInActiveWorkspace(): void {
  if (!activeWorkspaceId) return;
  sendMessage("newBoard", { workspaceId: activeWorkspaceId });
}

/**
 * キーバインド・コマンドパレットからのアクティブBoardの削除。確認ダイアログはサイドバーからの
 * 削除と共通。ワークスペースが1つだけのときの最後の1つはbun側が閉じないため、
 * 確認だけ出して何も起きない状態にならないよう手前で弾く
 */
function closeActiveBoard(): void {
  const active = activeBoardWithLabel();
  if (!active) return;
  const workspace = lastWorkspaces.find((w) => w.workspaceId === activeWorkspaceId);
  if (!workspace) return;
  if (workspace.boards.length === 1 && lastWorkspaces.length === 1) return;
  closeSidebarBoard(active.boardId, active.label);
}

/** キーバインド・コマンドパレットからのアクティブBoardの起動時レイアウトの紐づけ解除 */
function clearActiveBoardStartup(): void {
  if (activeBoardId) sendMessage("clearBoardStartup", { boardId: activeBoardId });
}

/**
 * キーバインド・コマンドパレットからのアクティブワークスペースの名前変更。
 * openRenameActiveBoardDialogと同じく、サイドバーの表示状態に依存しないよう入力ダイアログで受ける
 */
function openRenameActiveWorkspaceDialog(): void {
  const active = activeWorkspaceWithLabel();
  if (!active) return;
  openPromptDialog(
    "ワークスペースの名前を変更",
    "空のまま確定すると既定の連番ラベルへ戻ります。",
    active.label,
    (name) => {
      sendMessage("renameWorkspace", { workspaceId: active.workspaceId, name });
    },
  );
}

/**
 * キーバインド・コマンドパレットからのアクティブワークスペースの削除。中の全Boardの
 * PTYがまとめて落ちる破壊的操作なので確認ダイアログを挟む。最後の1つはbun側が閉じないため、
 * closeActiveBoardと同じ理由で手前で弾く
 */
function closeActiveWorkspace(): void {
  const active = activeWorkspaceWithLabel();
  if (!active || lastWorkspaces.length === 1) return;
  closeSidebarWorkspace(active.workspaceId, active.label);
}

/**
 * キーバインド・コマンドパレットからのウィンドウを閉じる操作。このウィンドウの全Boardの
 * PTYがまとめて落ちるため確認ダイアログを挟む（OSのクローズボタンと違い、
 * 検索して選ぶパレットからは誤爆しやすいため）
 */
function closeThisWindow(): void {
  openConfirmDialog(
    "このウィンドウを閉じますか？",
    "ウィンドウ内で実行中のプロセスは強制終了されます。",
    () => {
      sendMessage("closeWindow");
    },
  );
}

/**
 * コマンドパレット・キーバインドからのniwaterm自体の終了。全ウィンドウの全PTYが落ちる
 * 最も破壊的な操作なので、確認ダイアログを警告表示付きで挟む
 */
function quitApp(): void {
  openConfirmDialog(
    "niwatermを終了しますか？",
    "すべてのウィンドウが閉じ、実行中のプロセスは強制終了されます。",
    () => {
      sendMessage("quitApp");
    },
    true,
  );
}

/**
 * キーバインド・コマンドパレットからのアクティブBoardの名前変更。サイドバーのインライン編集と違い
 * サイドバーの表示状態に依存しないよう、入力ダイアログで受ける（初期値・空文字列の扱いは
 * サイドバー側と揃える）
 */
function openRenameActiveBoardDialog(): void {
  const active = activeBoardWithLabel();
  if (!active) return;
  const { boardId } = active;
  openPromptDialog(
    "Boardの名前を変更",
    "空のまま確定すると自動で付く名前へ戻ります。",
    active.label,
    (name) => {
      sendMessage("renameBoard", { boardId, name });
    },
  );
}

/**
 * ワークツリー紐づけの入力欄の初期値。そのBoardのフォーカス中タイルのアクティブタブが報告している
 * cwdを候補に出す。値はタブ変数の生値（WSLタブならLinuxパスのまま）で、絶対パスへの解決と
 * UNC形式への変換はbun側（board-worktree.ts）が行う
 */
function boardFocusedCwd(boardId: BoardId): string {
  for (const workspace of lastWorkspaces) {
    const board = workspace.boards.find((b) => b.boardId === boardId);
    if (!board) continue;
    const node = findNode(board.layout, board.focusedTileId);
    if (node?.kind !== "leaf") return "";
    return board.tabVars[node.activeTabId]?.["cwd"] ?? "";
  }
  return "";
}

/**
 * Boardに紐づくワークツリーの変更ダイアログ。初期値は今の紐づけではなくそのBoardのカレント
 * ディレクトリにする（「今いるディレクトリを紐づける」が最も多い操作のため）。
 * 空のまま確定すると紐づけを解除する
 */
function openSetBoardWorktreeDialog(boardId: BoardId): void {
  openPromptDialog(
    "Boardに紐づくワークツリーを設定",
    "空のまま確定すると紐づけを解除します。相対パスはこのBoardのカレントディレクトリ起点で解決します。",
    boardFocusedCwd(boardId),
    (path) => {
      sendMessage("setBoardWorktreePath", { boardId, path });
    },
  );
}

/** パスの末尾の名前。webviewにはnode:pathが無く、Windowsのパスも来るので両方の区切りで切る */
function pathBasename(path: string): string {
  return (
    path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() ?? path
  );
}

/**
 * サイドバーからのワークツリー削除の確認。実行はポップアップで`niwa worktree remove`を走らせるので、
 * 消せなかった理由やフックの出力はそこで読める
 */
function confirmRemoveBoardWorktree(boardId: BoardId, worktreePath: string): void {
  openConfirmDialog(
    `ワークツリー「${pathBasename(worktreePath)}」を削除しますか？`,
    `${worktreePath} をポップアップのniwa worktree removeで削除し、このワークツリーのBoardも閉じます。`,
    (checked) => {
      sendMessage("removeBoardWorktree", {
        boardId,
        deleteBranch: checked["deleteBranch"] === true,
        force: checked["force"] === true,
      });
    },
    true,
    [
      // ワークツリーを消すのは作業を終えた時なので、ブランチも一緒に片付けるのを初期値にする
      { id: "deleteBranch", label: "ブランチも削除する", shortcut: "b", defaultChecked: true },
      {
        id: "force",
        label: "強制的に削除する",
        description: "未コミットの変更・未pushのコミット・ロックがあっても削除します",
        shortcut: "f",
      },
    ],
  );
}

/** キーバインド・コマンドパレットからのアクティブBoardのワークツリー設定 */
function openSetActiveBoardWorktreeDialog(): void {
  if (activeBoardId) openSetBoardWorktreeDialog(activeBoardId);
}

/**
 * キーバインド・コマンドパレットからのフォーカス中タブの名前変更。タブバーのインライン編集と違い
 * タブバーが出ていなくても（1タブのタイルのオーバーレイ表示）使えるよう、入力ダイアログで受ける
 * （初期値・空文字列の扱いはタブバー側と揃える）
 */
function openRenameFocusedTabDialog(): void {
  if (!focusedTileId || !currentTabId || !lastLayout) return;
  const leaf = findNode(lastLayout, focusedTileId);
  if (!leaf || leaf.kind !== "leaf") return;
  const tabId = currentTabId;
  const index = leaf.tabIds.indexOf(tabId);
  if (index === -1) return;
  openPromptDialog(
    "タブの名前を変更",
    "空のまま確定すると既定の連番ラベルへ戻ります。",
    lastTabNames[tabId] || String(index + 1),
    (name) => {
      sendMessage("renameTab", { tabId, name });
    },
  );
}

/** タイルのタブバーからのタブ名変更。空文字列を送るとbun側でデフォルトの連番ラベルへ戻る */
function renameSidebarTab(tabId: TabId, name: string): void {
  sendMessage("renameTab", { tabId, name });
  imeEl.focus({ preventScroll: true });
}

/** サイドバーからのワークスペース名変更。空文字列を送るとbun側でデフォルトの連番ラベルへ戻る */
function renameSidebarWorkspace(workspaceId: WorkspaceId, name: string): void {
  sendMessage("renameWorkspace", { workspaceId, name });
  imeEl.focus({ preventScroll: true });
}

/** サイドバーに出せるビュー。先頭がワークスペース一覧で、続いて設定順のcustomView */
function sidebarSwitcherViews(): SidebarSwitcherView[] {
  return [
    { id: WORKSPACES_VIEW_ID, name: "Workspaces" },
    ...customViews.map((view) => ({ id: view.id, name: view.name })),
  ];
}

function sidebarViewIds(): string[] {
  return [WORKSPACES_VIEW_ID, ...customViews.map((view) => view.id)];
}

/**
 * コマンドパレットに並べるサイドバーのビュー。customViewが1つも無ければ切り替え先が無いので
 * 1件も出さない（ワークスペース一覧しか無い状態で切替の項目だけ並んでも選ぶ意味が無い）
 */
function commandPaletteSidebarViews(): SidebarSwitcherView[] {
  return customViews.length === 0 ? [] : sidebarSwitcherViews();
}

/**
 * コマンドパレットに並べる切り替え先のBoard。next-board/prev-boardと違いワークスペースを
 * またいで全て並べる（サイドバーを開いていなくても名前で目的のBoardへ1打で飛べるようにするため）。
 * アクティブなBoard自身は選んでも何も起きないので除く
 */
function commandPaletteBoards(): CommandPaletteBoardItem[] {
  return lastWorkspaces.flatMap((workspace, workspaceIndex) =>
    workspace.boards.flatMap<CommandPaletteBoardItem>((board, boardIndex) =>
      board.boardId === activeBoardId
        ? []
        : [
            {
              boardId: board.boardId,
              label: boardLabel(board, boardIndex),
              workspaceLabel: workspaceLabel(workspace, workspaceIndex),
            },
          ],
    ),
  );
}

/** コマンドパレットに並べる切り替え先のワークスペース。commandPaletteBoardsと同じくアクティブなもの自身は除く */
function commandPaletteWorkspaces(): CommandPaletteWorkspaceItem[] {
  return lastWorkspaces.flatMap<CommandPaletteWorkspaceItem>((workspace, index) =>
    workspace.workspaceId === activeWorkspaceId
      ? []
      : [
          {
            workspaceId: workspace.workspaceId,
            label: workspaceLabel(workspace, index),
            boardCount: workspace.boards.length,
          },
        ],
  );
}

/** コマンドパレットからのBoard切り替え。所属ワークスペースはboardIdから引く（別ワークスペースなら先に切り替わる） */
function switchToBoard(boardId: BoardId): void {
  const workspace = lastWorkspaces.find((w) => w.boards.some((b) => b.boardId === boardId));
  if (!workspace) return;
  activateSidebarBoard(workspace.workspaceId, boardId);
}

function findCustomView(viewId: string): ResolvedCustomViewConfig | null {
  return customViews.find((view) => view.id === viewId) ?? null;
}

/** URLからcustomViewを引く。タブとして開いたページがcustomViewかどうかの判定に使う */
function customViewOfUrl(url: string): ResolvedCustomViewConfig | null {
  return customViews.find((view) => view.url === url) ?? null;
}

function renderSidebarSwitcher(): void {
  sidebarSwitcherRoot.renderOnEvent(
    createElement(SidebarSwitcher, {
      views: sidebarSwitcherViews(),
      activeViewId: sidebarViewId,
      onSelect: setSidebarView,
    }),
  );
}

/**
 * サイドバーに出すビューを切り替える。
 * #sidebar-listはhidden属性で、#sidebar-custom-view内のOOPIFはtoggleHiddenで隠す
 * （OOPIFはdisplay:noneだけでは隠れないため）。#sidebar-custom-view自体は常にレイアウトを
 * 持たせたままにする必要があるため、非アクティブ時の見た目上の無効化はpointer-events経由で行う。
 * ただしOOPIFはネイティブのオーバーレイなのでCSSのpointer-eventsが効かず、toggleHiddenで
 * 見えなくしてもマウスイベントだけは奪い続ける（＝#sidebar-listのクリックが死ぬ）。
 * togglePassthroughを併用してネイティブ側でもイベントを素通りさせる必要がある。
 */
function setSidebarView(viewId: string): void {
  sidebarViewId = viewId;
  const showingCustom = viewId !== WORKSPACES_VIEW_ID;
  sidebarListEl.hidden = showingCustom;
  sidebarCustomViewEl.classList.toggle("active", showingCustom);
  if (showingCustom) ensureCustomViewPanel(viewId);
  updateCustomViewPanelVisibility();
  renderSidebarSwitcher();
}

/**
 * 表示中のビューのOOPIFだけを見せ、残りは隠したうえでマウスイベントも通す。
 * サイドバーごと閉じている間はどのビューも出さない（OOPIFはCSSの管轄外なので、
 * サイドバーをdisplay:noneにしてもネイティブ側のオーバーレイは残り続ける。
 * docs/known-issues/electrobun-hidden-webview-still-eats-mouse-events.md）
 */
function updateCustomViewPanelVisibility(): void {
  for (const [viewId, panel] of customViewPanelById) {
    const active = sidebarOpen && viewId === sidebarViewId && !htmlOverlayOpen();
    panel.webviewEl.toggleHidden(!active);
    panel.webviewEl.togglePassthrough(!active);
  }
}

/**
 * そのビューのOOPIFを用意する（初回表示時に1度だけ作る。出していないビューまで先に
 * 読み込むと、使わないHTMLのぶんだけOOPIFが増える）。
 * #sidebar-custom-viewは常に有効なレイアウトを持つ（position:absolute; inset:0;）ため、
 * 生成時点から一度も0x0でOOPIFを同期させずに済み、toggleHiddenで正しく隠せる。
 * ただしtoggleHidden()/togglePassthrough()はwebviewId確定後でないと送信先が無く
 * 無視されるため、初回のみdom-readyを待ってから呼ぶ
 */
function ensureCustomViewPanel(viewId: string): void {
  if (customViewPanelById.has(viewId)) return;
  const view = findCustomView(viewId);
  if (!view) return;
  const webviewEl = document.createElement("electrobun-webview") as WebviewTagElement;
  webviewEl.setAttribute("sandbox", "");
  webviewEl.src = view.url;
  webviewEl.on("dom-ready", () => {
    updateCustomViewPanelVisibility();
    // ネイティブ側のwebviewが用意できる前に送った位置は捨てられる（WebView2は
    // "Controller is NULL, cannot resize"）のに、送った側は最新の矩形として覚えてしまい
    // 二度と送り直さない。生成が済んだここで現在の矩形を強制的に送り直す
    webviewEl.syncDimensions(true);
  });
  attachCustomViewBridge(webviewEl, viewId);
  attachBrowserKeyForward(webviewEl);
  webviewEl.on("host-message", (e) => {
    handleBrowserKeyForwardMessage(null, (e as CustomEvent).detail);
  });
  sidebarCustomViewEl.appendChild(webviewEl);
  customViewPanelById.set(viewId, { webviewEl, url: view.url });
}

/**
 * customViewのHTMLから届いたniwaterm.callをbunへ中継する。call以外のhost-message
 * （execBrowserJsの結果）ならfalseを返し、呼び出し元の処理を続けさせる。
 * ハンドラ名はビューごとに独立しているため、どのビューからの呼び出しかも一緒に送る
 * （HTML側に名乗らせず呼び出し元のwebviewから引くのは、外部URLのHTMLが別ビューの
 * ハンドラを騙って呼べないようにするため）
 */
function handleCustomViewCallMessage(
  webviewEl: WebviewTagElement,
  viewId: string,
  detail: unknown,
): boolean {
  const call = parseCustomViewCallMessage(detail);
  if (!call) return false;
  customViewCallWebviewByCallId.set(call.callId, webviewEl);
  sendMessage("customViewCall", { ...call, viewId });
  return true;
}

/** webviewごとの、最後に注入したブートストラップ。ハンドラ名・配色のどちらも変わっていなければ注入し直さない */
const lastInjectedBootstrapByWebview = new WeakMap<WebviewTagElement, string>();

/** customViewのHTMLへwindow.niwatermを注入する */
function injectCustomViewBridge(webviewEl: WebviewTagElement, viewId: string): void {
  const view = findCustomView(viewId);
  if (!view) return;
  const script = buildCustomViewBootstrapScript(view.handlerNames, customViewTheme);
  lastInjectedBootstrapByWebview.set(webviewEl, script);
  webviewEl.executeJavascript(script);
}

/**
 * customViewのHTMLへwindow.niwatermを注入し、そこからの呼び出しを受け取れるようにする。
 * dom-readyはロードのたびに発火するため、HTML側でのリロード・ページ内遷移の後も注入し直される
 */
function attachCustomViewBridge(webviewEl: WebviewTagElement, viewId: string): void {
  webviewEl.on("dom-ready", () => {
    injectCustomViewBridge(webviewEl, viewId);
  });
  webviewEl.on("host-message", (e) => {
    handleCustomViewCallMessage(webviewEl, viewId, (e as CustomEvent).detail);
  });
}

/** customViews設定に合わせてサイドバーのビュー一覧とOOPIFを作成/更新/破棄する */
function applyCustomViews(views: ResolvedCustomViewConfig[]): void {
  customViews = views;
  // ビューが一覧だけならスイッチャーを出す意味が無い
  sidebarSwitcherEl.hidden = views.length === 0;
  for (const [viewId, panel] of customViewPanelById) {
    const view = findCustomView(viewId);
    if (!view) {
      panel.webviewEl.remove();
      customViewPanelById.delete(viewId);
      continue;
    }
    if (panel.url !== view.url) {
      // 読み込み直せばdom-readyでwindow.niwatermも注入し直される
      panel.webviewEl.loadURL(view.url);
      panel.url = view.url;
    } else if (
      buildCustomViewBootstrapScript(view.handlerNames, customViewTheme) !==
      lastInjectedBootstrapByWebview.get(panel.webviewEl)
    ) {
      // 設定のホットリロードでhandlers・配色だけが変わった場合。読み込み直すとHTML側の状態
      // （入力途中の値・スクロール位置）が消えるため、注入済みの値だけを差し替える
      injectCustomViewBridge(panel.webviewEl, viewId);
    }
  }
  // 出していたビューが設定から消えたらワークスペース一覧へ戻す
  setSidebarView(sidebarViewIds().includes(sidebarViewId) ? sidebarViewId : WORKSPACES_VIEW_ID);
}

function applySidebarVisibility(): void {
  sidebarEl.style.display = sidebarOpen ? "" : "none";
  sidebarDividerEl.style.display = sidebarOpen ? "" : "none";
  updateCustomViewPanelVisibility();
}

function toggleSidebar(): void {
  sidebarOpen = !sidebarOpen;
  applySidebarVisibility();
  saveSidebarOpen(sidebarOpen);
  if (sidebarOpen) renderSidebar(lastWorkspaces, activeWorkspaceId);
}

/**
 * サイドバーのビュー（ワークスペース一覧・各customView）を並び順で1つ送る／戻す。
 * customViewが1つも無ければ切り替え先が無いので何もしない
 */
function cycleSidebarView(delta: 1 | -1): void {
  const viewIds = sidebarViewIds();
  if (viewIds.length < 2) return;
  // 出していたビューが設定から消えた直後はindexOfが-1になり、delta:1でワークスペース一覧へ戻る
  const nextId =
    viewIds[(viewIds.indexOf(sidebarViewId) + delta + viewIds.length) % viewIds.length];
  if (nextId !== undefined) showSidebarView(nextId);
}

/**
 * 指定のビューをサイドバーへ出す（show-sidebar-viewキーバインド・コマンドパレット・CLIから）。
 * 未知のidは何もしない。閉じている間に切り替えても結果が見えないため、閉じていれば先に開く
 * （setSidebarViewより前に開く順序も必須で、逆順だとサイドバーが非表示のまま
 * customViewのOOPIFだけが表示されてしまう）
 */
function showSidebarView(viewId: string): void {
  if (!sidebarViewIds().includes(viewId)) return;
  if (!sidebarOpen) toggleSidebar();
  setSidebarView(viewId);
}

function updateFocusHighlight(): void {
  for (const tileEl of tileTreeEl.querySelectorAll<HTMLElement>(".tile")) {
    tileEl.classList.toggle("focused", tileEl.dataset["tileId"] === focusedTileId);
    tileEl.classList.toggle("zoomed", tileEl.dataset["tileId"] === zoomedTileId);
  }
}

// ---- カーソル描画（タイルごと） ----

/** カーソルが乗っているセル。描画済みの.termのテキストから引く */
function cursorCell(tabId: TabId, x: number, y: number): TermCell | null {
  const termEl = termElByTabId.get(tabId);
  if (!termEl) return null;
  return cellAt(termEl.textContent ?? "", x, y);
}

/**
 * ブロックカーソルはセルを塗りつぶすので、そのままだと下の文字が読めない。実ターミナルと同じく
 * カーソル色の地へ背景色の文字を重ね、反転表示にする。
 * 全角文字はCJKフォールバックグリフの実幅が2セル幅と一致しないため、.term内と同じく
 * .wideで2セル幅へ揃える
 */
function setCursorGlyph(cursorEl: HTMLDivElement, cell: TermCell | null): void {
  if (!cell || cell.char === " ") {
    if (cursorEl.childNodes.length > 0) cursorEl.replaceChildren();
    return;
  }
  const span = document.createElement("span");
  if (cell.wide) span.className = "wide";
  else if (isCellWidthMismatch(cell.char.codePointAt(0) ?? 0)) span.className = "narrow-fit";
  span.textContent = cell.char;
  cursorEl.replaceChildren(span);
}

// DECSCUSRの視覚形状ごとにDOM要素のサイズ・位置を変える（bar=左端の縦線、underline=下端の横線、
// block_hollow=枠線のみ）。libghostty-vtからshape不明値が来た場合も安全にblock扱いへフォールバックする
/**
 * アプリがOSC 22で指定したマウスポインタの形を反映する。.termだけでなく重なっている
 * .cursor・.copy-overlayの上でも同じ形にするため、それらを包む親要素へ設定する
 */
function applyMouseShape(termEl: HTMLDivElement, shape: MouseShape): void {
  const containerEl = termEl.parentElement;
  if (!containerEl) return;
  // 既定の"text"は#screenのcursor: textと同じなので、指定を外して継承に任せる
  const value = shape === "text" ? "" : shape;
  if (containerEl.style.cursor !== value) containerEl.style.cursor = value;
}

function updateCursorForTab(
  tabId: TabId,
  x: number,
  y: number,
  visible: boolean,
  shape: CursorShape,
): void {
  const cursorEl = cursorElByTabId.get(tabId);
  if (!cursorEl) return;
  if (!visible) {
    cursorEl.style.display = "none";
    if (cursorEl.childNodes.length > 0) cursorEl.replaceChildren();
    return;
  }
  // 全角文字の上では2セル分を覆う。全角文字の右半分を指された場合は左半分へ寄せる
  const cell = cursorCell(tabId, x, y);
  const cellCols = cell?.wide ? 2 : 1;
  const left = (cell?.col ?? x) * cellWidth;
  cursorEl.style.display = "block";
  cursorEl.classList.toggle("shape-bar", shape === "bar");
  cursorEl.classList.toggle("shape-underline", shape === "underline");
  cursorEl.classList.toggle("shape-block-hollow", shape === "block_hollow");
  cursorEl.style.left = `${left}px`;
  // 反転表示にするのは塗りつぶす形状だけ。block_hollow・bar・underlineは下の文字がそのまま見える
  const filled = shape !== "bar" && shape !== "underline" && shape !== "block_hollow";
  setCursorGlyph(cursorEl, filled ? cell : null);
  switch (shape) {
    case "bar":
      cursorEl.style.top = `${y * cellHeight}px`;
      cursorEl.style.width = "2px";
      cursorEl.style.height = `${cellHeight}px`;
      break;
    case "underline":
      cursorEl.style.top = `${(y + 1) * cellHeight - 2}px`;
      cursorEl.style.width = `${cellCols * cellWidth}px`;
      cursorEl.style.height = "2px";
      break;
    default:
      cursorEl.style.top = `${y * cellHeight}px`;
      cursorEl.style.width = `${cellCols * cellWidth}px`;
      cursorEl.style.height = `${cellHeight}px`;
      break;
  }
}

/**
 * コピーモードの選択ハイライトとカーソルを、ターミナル描画の上に重ねるオーバーレイとして描く。
 * bun側が桁・行（ビューポート座標）まで確定させて送ってくるので、ここは実測セルサイズを
 * 掛けてピクセルへ直すだけにする（DOMのSelectionは使わない。描画のたびにinnerHTMLを
 * 差し替える方式では選択が消えてしまうため）
 */
function updateCopyModeForTab(tabId: TabId, copyMode: CopyModeRenderState | null): void {
  const overlayEl = copyOverlayElByTabId.get(tabId);
  if (!overlayEl) return;
  if (!copyMode) {
    copyModeTabIds.delete(tabId);
    copyModeSearchTabIds.delete(tabId);
    if (overlayEl.childElementCount > 0) overlayEl.replaceChildren();
    overlayEl.classList.remove("active");
    return;
  }
  copyModeTabIds.add(tabId);
  if (copyMode.searchPrompt === null) copyModeSearchTabIds.delete(tabId);
  else copyModeSearchTabIds.add(tabId);
  overlayEl.classList.add("active");
  const frag = document.createDocumentFragment();
  // 検索の一致は選択の下に敷く（選択したまま検索を続けても選択範囲が見えるように）
  for (const row of copyMode.searchRows) {
    const el = document.createElement("div");
    el.className = "search-hit";
    el.style.left = `${row.startX * cellWidth}px`;
    el.style.top = `${row.y * cellHeight}px`;
    el.style.width = `${(row.endX - row.startX + 1) * cellWidth}px`;
    el.style.height = `${cellHeight}px`;
    frag.appendChild(el);
  }
  for (const row of copyMode.selectionRows) {
    const el = document.createElement("div");
    el.className = "sel";
    el.style.left = `${row.startX * cellWidth}px`;
    el.style.top = `${row.y * cellHeight}px`;
    el.style.width = `${(row.endX - row.startX + 1) * cellWidth}px`;
    el.style.height = `${cellHeight}px`;
    frag.appendChild(el);
  }
  if (copyMode.cursor) {
    // 全角文字の上では2セル分を覆う（bun側が桁をセルの開始位置へ寄せてくるので左端はそのまま）
    const cell = cursorCell(tabId, copyMode.cursor.x, copyMode.cursor.y);
    const el = document.createElement("div");
    el.className = "copy-cursor";
    el.style.left = `${copyMode.cursor.x * cellWidth}px`;
    el.style.top = `${copyMode.cursor.y * cellHeight}px`;
    el.style.width = `${(cell?.wide ? 2 : 1) * cellWidth}px`;
    el.style.height = `${cellHeight}px`;
    frag.appendChild(el);
  }
  // 検索プロンプト・メッセージはvimのコマンドラインと同じく画面下端に出す
  if (copyMode.searchPrompt !== null || copyMode.message !== null) {
    const el = document.createElement("div");
    el.className = copyMode.searchPrompt !== null ? "copy-status" : "copy-status warn";
    el.textContent =
      copyMode.searchPrompt !== null ? `${copyMode.searchPrompt}▏` : (copyMode.message ?? "");
    frag.appendChild(el);
  }
  overlayEl.replaceChildren(frag);
}

// コピー完了バッジを出しておく時間。見落とさない程度に長く、出力の邪魔にならない程度に短く
const COPIED_BADGE_MS = 1500;
let copiedBadgeTimer: ReturnType<typeof setTimeout> | null = null;
let shownCopiedBadgeEl: HTMLElement | null = null;

/** コピー完了バッジの表示先。popupが開いていればpopup、そうでなければフォーカス中タイルのタブ */
function activeCopiedBadgeEl(): HTMLElement | null {
  if (popupVisible) return popupCopiedBadgeEl;
  const tabContentEl = currentTabId ? tabContentElByTabId.get(currentTabId) : null;
  return tabContentEl?.querySelector<HTMLElement>(".copied-badge") ?? null;
}

/** クリップボードへ入った直後に、いま見えているターミナルの右上へ一定時間バッジを出す */
function showCopiedBadge(chars: number, lines: number): void {
  if (copiedBadgeTimer !== null) clearTimeout(copiedBadgeTimer);
  // 連続コピーの間にタブ・popupを移っていると表示先が変わるため、前のバッジを明示的に消す
  shownCopiedBadgeEl?.classList.remove("show");
  const badgeEl = activeCopiedBadgeEl();
  if (!badgeEl) return;
  badgeEl.textContent = lines > 1 ? `COPIED · ${lines}行` : `COPIED · ${chars}文字`;
  badgeEl.classList.add("show");
  shownCopiedBadgeEl = badgeEl;
  copiedBadgeTimer = setTimeout(() => {
    copiedBadgeTimer = null;
    badgeEl.classList.remove("show");
  }, COPIED_BADGE_MS);
}

/** スクロールバック閲覧中であることを示すバッジの表示切替（CSSの::afterで描画） */
function updateScrollIndicator(tabId: TabId, viewportPinned: boolean): void {
  const tabContentEl = tabContentElByTabId.get(tabId);
  tabContentEl?.classList.toggle("scrolled-history", !viewportPinned);
}

/**
 * .termの左上が#screen内のどこにあるか（タブごと）。
 *
 * getBoundingClientRectは「レイアウトが汚れていれば同期で計算し直す」読み取りで、
 * .termのinnerHTML差し替え直後に呼ぶと作り直したセル数百個のレイアウトがその場で走る。
 * updateImePositionは出力のたびに呼ばれるため、実測するのはタイル配置が変わったときだけにして
 * 残りはこのキャッシュで済ませる（求めているのは配置の情報で、ターミナルの中身には依らない）。
 */
const termOffsetByTabId = new Map<TabId, { left: number; top: number }>();

/** .termが動きうる操作（リサイズ・タイル構成の変更・タブの移動）のたびに呼ぶ */
function invalidateTermOffsets(): void {
  termOffsetByTabId.clear();
}

function termOffset(tabId: TabId, termEl: HTMLElement): { left: number; top: number } {
  const cached = termOffsetByTabId.get(tabId);
  if (cached) return cached;
  const termRect = termEl.getBoundingClientRect();
  const screenRect = screenEl.getBoundingClientRect();
  const offset = { left: termRect.left - screenRect.left, top: termRect.top - screenRect.top };
  // 非表示の.term（Board・ワークスペース切替の直後など）は0x0で返るため、その値は覚えない。
  // 覚えてしまうと、表示へ戻ってもリサイズが起きるまで誤った位置を返し続ける
  if (termRect.width > 0 || termRect.height > 0) termOffsetByTabId.set(tabId, offset);
  return offset;
}

// IME候補ウィンドウと未確定文字列を、フォーカス中タイルのカーソル位置に追従させる
function updateImePosition(x: number, y: number): void {
  if (!currentTabId) return;
  const termEl = termElByTabId.get(currentTabId);
  if (!termEl) return;
  const offset = termOffset(currentTabId, termEl);
  const left = offset.left + x * cellWidth;
  const top = offset.top + y * cellHeight;
  imeEl.style.left = `${left}px`;
  imeEl.style.top = `${top}px`;
  compositionEl.style.left = `${left}px`;
  compositionEl.style.top = `${top}px`;
}

// ---- リサイズ（タイルごと） ----
function sendResize(tabId: TabId): void {
  measureCell();
  const termEl = termElByTabId.get(tabId);
  if (!termEl) return;
  const cols = Math.max(2, Math.floor(termEl.clientWidth / cellWidth));
  const rows = Math.max(2, Math.floor(termEl.clientHeight / cellHeight));
  sendMessage("resize", { tabId, cols, rows, cellWidth, cellHeight });
  resizeSentTabIds.add(tabId);
  sendInitialResizeToHiddenSiblings(tabId, cols, rows);
}

/**
 * 同じタイルの背面タブのうち、まだ一度もresizeを送っていないものへ実測サイズを配る。
 *
 * 背面タブはdisplay:noneでclientWidth/Heightが0になり、ResizeObserverのコールバックも
 * スキップされる（ensureTerminalTabContent参照）。bun側はhandleResizeでの実測cols/rows到達を
 * PTY起動の合図にしている（spawnSessionPending）ため、そのままだとユーザーが
 * そのタブを開くまでPTYが起動せず、レイアウトプリセットのcommandも流れない
 * （背面タブでサーバーを起動するプリセットが動かない）。
 *
 * 同じタイルのタブはジオメトリが同一なので、表示中のタブで測れた値をそのまま使える。
 * 2回目以降は各タブ自身のResizeObserver（再表示時）に任せ、ここでは何もしない
 */
function sendInitialResizeToHiddenSiblings(sourceTabId: TabId, cols: number, rows: number): void {
  const tileId = tileIdOfTab(sourceTabId);
  if (tileId === null) return;
  for (const tabId of tabIdsByTileId.get(tileId) ?? []) {
    if (tabId === sourceTabId || resizeSentTabIds.has(tabId)) continue;
    // ブラウザタブはtermElを持たない（リサイズはElectrobun側が追従する）
    if (!termElByTabId.has(tabId)) continue;
    resizeSentTabIds.add(tabId);
    sendMessage("resize", { tabId, cols, rows, cellWidth, cellHeight });
  }
}

// ---- 画面に出ていないタブのPTY起動 ----
// bun側はPTYの起動を実測cols/rowsの到着まで保留する。表示中のタブは.termのResizeObserverが
// 実寸を送るが、画面に出ていないタブ（非アクティブなBoard・ズームで隠れたタイル）は
// ここで測って送らないと、表示するまで起動しない（send-keysもcaptureも効かない）

/** configを受け取るまではフォント・余白が既定値のままで、測っても表示時と合わないため待つ */
let configReceived = false;
let pendingSpawnLayouts: PendingSpawnLayout[] = [];
/** resizeを送ったがbunの起動がまだsnapshotに反映されていないタブ。同じタブへ二重に送らない */
const hiddenResizeSentTabIds = new Set<TabId>();
let hiddenSpawnScheduled = false;
/** 重ね置きでないタブバーの高さ。表示中のタブバーから拾って覚えておく */
let lastTabBarHeight: number | null = null;

function scheduleHiddenBoardSpawn(): void {
  if (hiddenSpawnScheduled) return;
  hiddenSpawnScheduled = true;
  // render処理の途中で強制レイアウトを起こさないよう、DOM更新が済んでから測る
  setTimeout(() => {
    hiddenSpawnScheduled = false;
    spawnHiddenBoardTabs();
  }, 0);
}

/**
 * 表示中の.termを持つタブか。そういうタブはResizeObserverに任せる。こちらからも送ると
 * 起動直後に2回目のresizeが届き、子プロセスがSIGWINCHを取りこぼしうるため
 */
function isTermOnScreen(tabId: TabId): boolean {
  const termEl = termElByTabId.get(tabId);
  // display:noneの祖先を持つ要素は矩形を持たない
  return termEl !== undefined && termEl.getClientRects().length > 0;
}

function spawnHiddenBoardTabs(): void {
  const pendingTabIds = new Set(pendingSpawnLayouts.flatMap((entry) => entry.pendingTabIds));
  for (const tabId of hiddenResizeSentTabIds) {
    if (!pendingTabIds.has(tabId)) hiddenResizeSentTabIds.delete(tabId);
  }
  if (!configReceived) return;
  const needsMeasure = (tabId: TabId) =>
    !hiddenResizeSentTabIds.has(tabId) && !isTermOnScreen(tabId);
  const targets = pendingSpawnLayouts.filter((entry) => entry.pendingTabIds.some(needsMeasure));
  if (targets.length === 0) return;
  // 最小化中などで画面が0x0の間は測れない。PTYは保留されたままなので次のrenderで測り直す
  if (screenEl.clientWidth === 0 || screenEl.clientHeight === 0) return;
  measureCell();
  const tabBarHeight = visibleTabBarHeight();
  for (const entry of targets) {
    const sizes = measureHiddenTiles({
      host: screenEl,
      layout: entry.layout,
      overlayTabBar: (leaf) =>
        isTabBarOverlaid(leaf.tabIds.length, liveBrowserTabIds.has(leaf.activeTabId)),
      tabBarHeight,
    });
    for (const leaf of listLeaves(entry.layout)) {
      const size = sizes.get(leaf.id);
      if (!size) continue;
      const cols = Math.max(2, Math.floor(size.width / cellWidth));
      const rows = Math.max(2, Math.floor(size.height / cellHeight));
      for (const tabId of leaf.tabIds) {
        if (!entry.pendingTabIds.includes(tabId) || !needsMeasure(tabId)) continue;
        hiddenResizeSentTabIds.add(tabId);
        // 背面タブへの初回配布（sendInitialResizeToHiddenSiblings）と二重に送らない
        resizeSentTabIds.add(tabId);
        sendMessage("resize", { tabId, cols, rows, cellWidth, cellHeight });
      }
    }
  }
}

/**
 * 重ね置きでないタブバーの高さ。中身（Reactのタブ）で決まるので表示中の実物から測る。
 * 表示中に1つも無ければ前回測れた値を使う。起動直後のようにまだReactが描いておらず一度も
 * 測れていなければnullで、measureHiddenTilesが中身の高さを再現して測る
 */
function visibleTabBarHeight(): number | null {
  for (const barEl of tabBarElByTileId.values()) {
    if (barEl.classList.contains("overlay")) continue;
    const height = barEl.offsetHeight;
    if (height > 0) {
      lastTabBarHeight = height;
      break;
    }
  }
  return lastTabBarHeight;
}

function tileIdOfTab(tabId: TabId): TileId | null {
  for (const [tileId, tabIds] of tabIdsByTileId) {
    if (tabIds.includes(tabId)) return tileId;
  }
  return null;
}

/** ページ単位スクロール（Cmd+Up/Down等）の1ページ分の行数。表示中の行数をそのまま使う */
function visibleRows(tabId: TabId): number {
  const termEl = termElByTabId.get(tabId);
  if (!termEl) return 1;
  return Math.max(1, Math.floor(termEl.clientHeight / cellHeight));
}

// ---- マウスレポート（TUIアプリへのマウス操作転送）----
// アプリがマウストラッキング（DECSET 9/1000/1002/1003）を有効にしている間は、クリック・
// ドラッグ・ホイールをエスケープシーケンスに変換してPTYへ流す（変換自体はbun側のlibghostty-vt）。
// Shift併用時は転送せず、niwaterm側のテキスト選択・スクロールバック閲覧へフォールバックする
// （xterm系・Ghostty等と同じ慣習）
const mouseTrackingByTabId = new Map<TabId, { tracking: boolean; anyMotion: boolean }>();
/** 押下中のDOMボタン番号。ドラッグ中は.termの外へ出ても押し始めたタブへ送り続ける */
const pressedMouseButtons = new Set<number>();
let mouseDragTabId: TabId | null = null;
let pendingMouseMotion: {
  tabId: TabId;
  termEl: HTMLElement;
  button: MouseButton | null;
  event: MouseEvent;
} | null = null;
let mouseMotionFrameRequested = false;

function isMouseTracking(tabId: TabId): boolean {
  return mouseTrackingByTabId.get(tabId)?.tracking === true;
}

/** イベント対象からターミナル(.term)とそのtabIdを引く。タイル・ポップアップの双方に効く */
function findTerminalAt(
  target: EventTarget | null,
): { tabId: TabId; termEl: HTMLDivElement } | null {
  const el = target instanceof HTMLElement ? target.closest<HTMLElement>(".term") : null;
  if (!el) return null;
  for (const [tabId, termEl] of termElByTabId) {
    if (termEl === el) return { tabId, termEl };
  }
  return null;
}

function sendMouseReport(
  tabId: TabId,
  termEl: HTMLElement,
  action: MouseAction,
  button: MouseButton | null,
  e: MouseEvent,
): void {
  const rect = termEl.getBoundingClientRect();
  sendMessage("mouseEvent", {
    tabId,
    event: {
      action,
      button,
      // .termの左上を原点としたピクセル座標。領域外へドラッグした場合は負値・超過値になるが、
      // それも含めてlibghostty-vt側が判断する（ビューポート外の扱いはモード依存のため）
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      mods: mouseModsFromEvent(e),
      anyButtonPressed: pressedMouseButtons.size > 0,
    },
  });
}

/** ドラッグ中に押されているボタンのうち、最初に押されたものを代表として報告する */
function draggingMouseButton(): MouseButton | null {
  for (const button of pressedMouseButtons) {
    const mapped = domMouseButton(button);
    if (mapped) return mapped;
  }
  return null;
}

/** 移動イベントは1フレーム1件へ間引く（同一セル内の重複はbun側でも落とされる） */
function queueMouseMotion(
  tabId: TabId,
  termEl: HTMLElement,
  button: MouseButton | null,
  event: MouseEvent,
): void {
  pendingMouseMotion = { tabId, termEl, button, event };
  if (mouseMotionFrameRequested) return;
  mouseMotionFrameRequested = true;
  requestAnimationFrame(() => {
    mouseMotionFrameRequested = false;
    flushMouseMotion();
  });
}

/** 押下・解放より後に古い移動が届かないよう、送信前に溜まっている分を吐き出す */
function flushMouseMotion(): void {
  const pending = pendingMouseMotion;
  pendingMouseMotion = null;
  if (!pending) return;
  sendMouseReport(pending.tabId, pending.termEl, "motion", pending.button, pending.event);
}

document.addEventListener("mousedown", (e) => {
  // 修飾キー＋クリックでリンクを開く場面では、TUIアプリへのマウスレポートも既定のテキスト選択も
  // 起こさない（実際に開くのは同じリンクの上でボタンを離したとき）
  pressedLink = e.button === 0 && linkModifierHeld(e) ? linkAtEvent(e) : null;
  if (pressedLink) {
    e.preventDefault();
    return;
  }
  if (e.shiftKey) return;
  const hit = findTerminalAt(e.target);
  if (!hit || !isMouseTracking(hit.tabId)) return;
  const button = domMouseButton(e.button);
  if (!button) return;
  // 既定のテキスト選択開始を止める（選択したい場合はShift併用でこの分岐に入らない）。
  // フォーカス移動は別のmousedownリスナー（tileTreeEl / popupEl）が明示的に行うため影響しない
  e.preventDefault();
  flushMouseMotion();
  pressedMouseButtons.add(e.button);
  mouseDragTabId = hit.tabId;
  sendMouseReport(hit.tabId, hit.termEl, "press", button, e);
});

document.addEventListener("mousemove", (e) => {
  if (mouseDragTabId !== null) {
    const termEl = termElByTabId.get(mouseDragTabId);
    if (termEl) queueMouseMotion(mouseDragTabId, termEl, draggingMouseButton(), e);
    return;
  }
  if (e.shiftKey) return;
  const hit = findTerminalAt(e.target);
  // ボタンを押していない間の移動を要求するのはDECSET 1003のみ
  if (!hit || !mouseTrackingByTabId.get(hit.tabId)?.anyMotion) return;
  queueMouseMotion(hit.tabId, hit.termEl, null, e);
});

document.addEventListener("mouseup", (e) => {
  if (mouseDragTabId === null) return;
  if (!pressedMouseButtons.delete(e.button)) return;
  const tabId = mouseDragTabId;
  if (pressedMouseButtons.size === 0) mouseDragTabId = null;
  const button = domMouseButton(e.button);
  const termEl = termElByTabId.get(tabId);
  if (!button || !termEl) return;
  flushMouseMotion();
  sendMouseReport(tabId, termEl, "release", button, e);
});

// ---- ドラッグ選択の開始・終了検知（描画保留の開始・解除）----
// 上のマウスレポートと排他の関係にある。アプリがマウスを掴んでいるターミナルでは既定の
// テキスト選択が起きない（Shift併用のときだけ選択になる）ため、その場合は保留しない
document.addEventListener("mousedown", (e) => {
  if (e.button !== 0) return;
  if (pressedLink) return;
  const hit = findTerminalAt(e.target);
  if (!hit) return;
  if (!e.shiftKey && isMouseTracking(hit.tabId)) return;
  // Chromiumは選択が残っているとShift+押下を「その選択を広げる」操作として扱う。押下時に
  // tileTreeElのリスナーがimeElへフォーカスを移すので選択の端はtextareaの中にあり、
  // .termへは広げられずに何も選択されない。ターミナル外の選択は捨てて新しい選択として始めさせる
  if (e.shiftKey) {
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0 && !hit.termEl.contains(selection.anchorNode)) {
      selection.removeAllRanges();
    }
  }
  selectionDragging = true;
  selectionDragStartedAt = performance.now();
});

function endSelectionDrag(): void {
  if (!selectionDragging) return;
  selectionDragging = false;
  // 保留分の反映は選択を消すため、copyOnSelect等の他のmouseupリスナーが選択範囲を
  // 読み終えてから流す（マイクロタスクはリスナーごとに回るので次のタスクまで待つ）
  setTimeout(flushPendingTermHtml, 0);
}

document.addEventListener("mouseup", endSelectionDrag);
// ウィンドウ外でボタンを離すとmouseupが届かないため、押していない移動とフォーカス喪失も
// ドラッグ終了とみなす（取りこぼすと描画が止まったままになる）
document.addEventListener("mousemove", (e) => {
  if (e.buttons === 0) endSelectionDrag();
});
window.addEventListener("blur", endSelectionDrag);
// 選択済みテキストを掴み直すとドラッグ&ドロップへ移行し、以降mouseup/mousemoveの代わりに
// dragendだけが飛ぶ。ペン・タッチ由来の取り消しも同じく通常の解除経路へ来ない
document.addEventListener("dragend", endSelectionDrag);
document.addEventListener("pointerup", endSelectionDrag);
document.addEventListener("pointercancel", endSelectionDrag);
// 解除の入口をすべて取りこぼしても、打鍵したならドラッグ中ではない。上限の2秒を待つと
// 打った文字だけが遅れて出る（カーソルは別経路なので先に動く）ため、ここで打ち切る。
// 修飾キー単体はShift+ドラッグの途中でも押されうるので除く
document.addEventListener("keydown", (e) => {
  if (e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta") return;
  endSelectionDrag();
});

// ---- マウスホイール（スクロールバック閲覧 / マウスレポート）----
// トラックパッドの細かいpxイベントを取りこぼさないよう、tabIdごとに端数を蓄積してから
// 1セルに満たない分は次回に持ち越す
const wheelAccumPxByTabId = new Map<TabId, number>();
const wheelAccumPxXByTabId = new Map<TabId, number>();

/** 蓄積したpxから移動セル数を切り出す（端数は次回へ持ち越す） */
function takeWheelCells(
  accumByTabId: Map<TabId, number>,
  tabId: TabId,
  deltaPx: number,
  cellPx: number,
): number {
  const accumulated = (accumByTabId.get(tabId) ?? 0) + deltaPx;
  const cells = Math.trunc(accumulated / cellPx);
  accumByTabId.set(tabId, accumulated - cells * cellPx);
  return cells;
}

/**
 * ホイールの送信先ターミナルを引く。.term上ならそのタブ、タイル内のターミナル外
 * （タブバー等）ならそのタイルのアクティブタブへ送る。ホバーボタンのパネル上は送らない
 */
function findWheelTarget(
  target: EventTarget | null,
): { tabId: TabId; termEl: HTMLDivElement } | null {
  // ホバーボタンのパネルはタイル内に重ねて置くため、除かないとパネルを自前でスクロールできない
  if (target instanceof Element && target.closest(".hover-panel")) return null;
  const hit = findTerminalAt(target);
  if (hit) return hit;
  const tileEl = target instanceof HTMLElement ? target.closest<HTMLElement>(".tile") : null;
  const tileId = tileEl?.dataset["tileId"];
  const tabId = tileId ? activeTabByTile.get(tileId) : undefined;
  const termEl = tabId ? termElByTabId.get(tabId) : undefined;
  // ターミナルタブのみ対象（ブラウザタブはOOPIF自身のネイティブスクロールに任せる）
  if (!tabId || !termEl) return null;
  return { tabId, termEl };
}

// タイル内のターミナルとポップアップの双方に効かせるため、documentレベルで委譲する
document.addEventListener(
  "wheel",
  (e) => {
    const hit = findWheelTarget(e.target);
    if (!hit) return;
    const { tabId, termEl } = hit;
    e.preventDefault();
    // deltaMode: 0=pixel, 1=line, 2=page（DOM_DELTA_*）。line/pageは行高/表示行数で近似する
    const deltaPxY =
      e.deltaMode === 1
        ? e.deltaY * cellHeight
        : e.deltaMode === 2
          ? e.deltaY * visibleRows(tabId) * cellHeight
          : e.deltaY;
    const lines = takeWheelCells(wheelAccumPxByTabId, tabId, deltaPxY, cellHeight);

    if (isMouseTracking(tabId) && !e.shiftKey) {
      // マウスレポート中はスクロールバックを動かさず、ホイールをボタン押下としてアプリへ送る
      const deltaPxX = e.deltaMode === 0 ? e.deltaX : e.deltaX * cellWidth;
      const cols = takeWheelCells(wheelAccumPxXByTabId, tabId, deltaPxX, cellWidth);
      for (const [cells, axis] of [
        [lines, "vertical"],
        [cols, "horizontal"],
      ] as const) {
        const report = wheelReport(cells, axis);
        if (!report) continue;
        for (let i = 0; i < report.count; i++) {
          sendMouseReport(tabId, termEl, "press", report.button, e);
        }
      }
      return;
    }
    if (lines !== 0) sendMessage("scroll", { tabId, deltaLines: lines });
  },
  { passive: false },
);

// ---- 境界ドラッグでのリサイズ ----
const MIN_TILE_PX = 80;

function attachDividerDrag(dividerEl: HTMLDivElement, splitId: TileId): void {
  dividerEl.addEventListener("pointerdown", (e) => {
    const splitEl = splitElBySplitId.get(splitId);
    if (!splitEl) return;
    // divider自体はフォーカス不可な要素だが、既定動作でフォーカスがbodyへ移ってしまうため
    // 明示的にpreventDefaultしてimeElへのフォーカスを維持する
    e.preventDefault();
    dividerEl.setPointerCapture(e.pointerId);
    const direction = splitEl.dataset["direction"] === "column" ? "column" : "row";
    const rect = splitEl.getBoundingClientRect();
    const total = direction === "row" ? rect.width : rect.height;
    draggingSplitId = splitId;

    const ratioFromEvent = (ev: PointerEvent): number => {
      const pos = direction === "row" ? ev.clientX - rect.left : ev.clientY - rect.top;
      return Math.min(1 - MIN_TILE_PX / total, Math.max(MIN_TILE_PX / total, pos / total));
    };

    const onMove = (ev: PointerEvent): void => {
      const ratio = ratioFromEvent(ev);
      const firstEl = splitEl.children[0] as HTMLElement;
      const secondEl = splitEl.children[2] as HTMLElement;
      firstEl.style.flex = `${ratio} 0 0%`;
      secondEl.style.flex = `${1 - ratio} 0 0%`;
    };

    const onUp = (ev: PointerEvent): void => {
      dividerEl.removeEventListener("pointermove", onMove);
      dividerEl.removeEventListener("pointerup", onUp);
      const ratio = ratioFromEvent(ev);
      draggingSplitId = null;
      pendingSplitRatio = { splitId, ratio };
      sendMessage("resizeSplit", { splitId, ratio });
      imeEl.focus({ preventScroll: true });
      // ドラッグ中はResizeObserver経由のresize送信を抑制していたため、確定サイズで送り直す
      // （非表示タブはclientWidth/Heightが0になるため、表示中のタブだけを対象にする）
      for (const tabId of activeTabByTile.values()) {
        sendResize(tabId);
      }
    };

    dividerEl.addEventListener("pointermove", onMove);
    dividerEl.addEventListener("pointerup", onUp);
  });
}

// ---- ポップアップ枠のドラッグ（移動・8方向リサイズ）----
// ツールバー（高さ28px）と下の余白を引いても数行残る高さ、ボタン3つ（24px×3）が
// 潰れない幅を下限にする
const MIN_POPUP_WIDTH_PX = 120;
const MIN_POPUP_HEIGHT_PX = 80;

function attachPopupDrag(handleEl: HTMLElement, mode: PopupDragMode): void {
  handleEl.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    // 2本目のポインタ（マルチタッチ・別ボタン）は無視する
    if (draggingPopup) return;
    if (!currentPopupTabId || !popupVisible) return;
    // ツールバーはReactのルートコンテナ自身であり、popup-toolbar.tsxのstopPropagationは
    // 同じ要素へ張ったこのリスナーを止められない。ボタンの上でドラッグを始めると
    // setPointerCaptureがclickを奪ってボタンが効かなくなるため、
    // ハンドル要素そのものを押したときだけ受け付ける
    if (mode === "move" && e.target !== handleEl) return;
    // 既定動作でフォーカスがbodyへ移るのを防ぎ、imeElのフォーカスを維持する（dividerと同じ）
    e.preventDefault();
    handleEl.setPointerCapture(e.pointerId);

    const containerRect = popupEl.getBoundingClientRect();
    const boxRect = popupBoxEl.getBoundingClientRect();
    const container = { width: containerRect.width, height: containerRect.height };
    // 全要素がborder-boxなので、実測rectをそのままパーセントへ戻せば元の指定値に一致する
    // （移動だけのドラッグで枠の寸法が変わらない）
    const start = {
      left: boxRect.left - containerRect.left,
      top: boxRect.top - containerRect.top,
      width: boxRect.width,
      height: boxRect.height,
    };
    const startX = e.clientX;
    const startY = e.clientY;
    let latest = clampPopupGeometry(toPercentGeometry(start, container));
    draggingPopup = true;

    const geometryFromEvent = (ev: PointerEvent): PopupGeometry =>
      clampPopupGeometry(
        toPercentGeometry(
          resolvePopupDrag({
            mode,
            start,
            dx: ev.clientX - startX,
            dy: ev.clientY - startY,
            container,
            min: { width: MIN_POPUP_WIDTH_PX, height: MIN_POPUP_HEIGHT_PX },
          }),
          container,
        ),
      );

    const finish = (commit: boolean): void => {
      handleEl.removeEventListener("pointermove", onMove);
      handleEl.removeEventListener("pointerup", onUp);
      handleEl.removeEventListener("pointercancel", onUp);
      if (handleEl.hasPointerCapture(e.pointerId)) handleEl.releasePointerCapture(e.pointerId);
      cancelPopupDrag = null;
      draggingPopup = false;
      if (!commit || !currentPopupTabId) return;
      pendingPopupGeometry = latest;
      sendMessage("setPopupGeometry", latest);
      imeEl.focus({ preventScroll: true });
      // ドラッグ中はResizeObserver経由のresize送信を抑制していたため、確定サイズで送り直す
      sendResize(currentPopupTabId);
    };

    const onMove = (ev: PointerEvent): void => {
      latest = geometryFromEvent(ev);
      // ドラッグ中はローカルDOMだけ更新し、RPCはpointerupまで送らない
      applyPopupBoxStyle(latest);
    };

    const onUp = (ev: PointerEvent): void => {
      if (ev.type === "pointerup") latest = geometryFromEvent(ev);
      finish(true);
    };

    cancelPopupDrag = () => finish(false);
    handleEl.addEventListener("pointermove", onMove);
    handleEl.addEventListener("pointerup", onUp);
    // OS都合でジェスチャが打ち切られてもdraggingPopupを立てっぱなしにしない
    // （残るとポップアップのresize送信とstyle反映が両方とも止まる）
    handleEl.addEventListener("pointercancel", onUp);
  });
}

function attachPopupDrags(): void {
  for (const el of popupResizeHandleEls) {
    attachPopupDrag(el, el.dataset["dir"] as PopupDragMode);
  }
  // ツールバーの空き領域（ボタンより左）が枠の移動ハンドルを兼ねる
  attachPopupDrag(popupToolbarEl, "move");
}

// ---- ポップアップのツールバーのホバー表示（appearance.popupToolbar === "hover"）----
// 考え方はタブが1つだけのタイルのタブバーと同じ（updateTabBarOverlay参照）。

/**
 * ツールバーを呼び出す#popup-boxの上端からの距離(px)。上辺のリサイズの掴み代
 * （.popup-resize-handle[data-dir="n"]）と同じ高さにし、掴み代へ寄せればツールバーも出るようにする
 */
const POPUP_TOOLBAR_REVEAL_EDGE_PX = 6;

function setPopupToolbarRevealed(revealed: boolean): void {
  popupToolbarEl.classList.toggle("revealed", revealed);
}

/**
 * マウスが上端の呼び出し帯に入ったか、または出ているツールバーの上にいるかを見る。
 * #popupは画面全体を覆うので、枠の外へ出たときもここで拾える
 */
popupEl.addEventListener("mousemove", (e) => {
  if (!popupBoxEl.classList.contains("toolbar-hover")) return;
  // 移動・リサイズのドラッグ中はポインタが掴んだ要素へ固定され、帯の判定がずれる
  if (draggingPopup) return;
  const target = e.target instanceof Element ? e.target : null;
  let revealed = target?.closest("#popup-toolbar") === popupToolbarEl;
  if (!revealed && target && popupBoxEl.contains(target)) {
    const offsetY = e.clientY - popupBoxEl.getBoundingClientRect().top;
    revealed = offsetY >= 0 && offsetY <= POPUP_TOOLBAR_REVEAL_EDGE_PX;
  }
  setPopupToolbarRevealed(revealed);
});

// ウィンドウの外へ抜けるとmousemoveが来なくなり、出したままのツールバーが残る
document.documentElement.addEventListener("mouseleave", () => {
  if (!draggingPopup) setPopupToolbarRevealed(false);
});

/** サイドバーと#screen間のdivider。タイル分割と異なりbunのtreeに属さないローカルUI状態
 * のため、resizeSplitのようなRPC送信はせずlocalStorageへ直接保存する */
function attachSidebarDividerDrag(): void {
  sidebarDividerEl.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    sidebarDividerEl.setPointerCapture(e.pointerId);
    draggingSidebar = true;
    const startX = e.clientX;
    const startWidth = sidebarEl.getBoundingClientRect().width;

    const widthFromEvent = (ev: PointerEvent): number => {
      const total = document.body.clientWidth;
      const maxWidth = Math.max(
        MIN_SIDEBAR_WIDTH_PX,
        Math.min(total * MAX_SIDEBAR_WIDTH_RATIO, total - MIN_TILE_PX),
      );
      const rawWidth = startWidth + (ev.clientX - startX);
      return Math.min(maxWidth, Math.max(MIN_SIDEBAR_WIDTH_PX, rawWidth));
    };

    const onMove = (ev: PointerEvent): void => {
      applySidebarWidth(widthFromEvent(ev));
    };

    const onUp = (ev: PointerEvent): void => {
      sidebarDividerEl.removeEventListener("pointermove", onMove);
      sidebarDividerEl.removeEventListener("pointerup", onUp);
      draggingSidebar = false;
      sidebarWidth = widthFromEvent(ev);
      applySidebarWidth(sidebarWidth);
      saveSidebarWidth(sidebarWidth);
      imeEl.focus({ preventScroll: true });
      // ドラッグ中はResizeObserver経由のresize送信を抑制していたため、確定サイズで送り直す
      for (const tabId of activeTabByTile.values()) {
        sendResize(tabId);
      }
    };

    sidebarDividerEl.addEventListener("pointermove", onMove);
    sidebarDividerEl.addEventListener("pointerup", onUp);
  });
}

// ---- ジャンプヒント（vimiumのfヒント相当。ラベルを出して1〜2打で飛ぶ）----
const hintMode = createHintMode(hintLayerEl);

/** Board行のジャンプ先解決用。サイドバーのDOMにはboardIdしか持たせていないので状態側から引く */
function workspaceIdOfBoard(boardId: BoardId): WorkspaceId | null {
  for (const entry of lastWorkspaces) {
    if (entry.boards.some((board) => board.boardId === boardId)) return entry.workspaceId;
  }
  return null;
}

/**
 * ラベルを出すジャンプ先を集める。並び順がそのまま短いラベルの割り当て順になるため、
 * 打つ頻度が高いアクティブBoardのタイル・タブを先に、サイドバーの行を後ろに置く。
 * 画面に出ていない要素（ズームで畳まれたタイル・閉じたサイドバー・スクロールで流れた行）は
 * createHintMode側の可視判定で落ちるので、ここでは並べるだけでよい
 */
function collectHintTargets(): HintTarget[] {
  const targets: HintTarget[] = [];
  for (const leaf of lastLayout ? listLeaves(lastLayout) : []) {
    const tileId = leaf.id;
    const tileEl = tileElByTileId.get(tileId);
    // ブラウザタブを表示中のタイルはネイティブのオーバーレイ(OOPIF)がHTMLより手前に描かれるため、
    // タイル中央へ置いたラベルが見えない（docs/known-issues/electrobun-hidden-webview-still-eats-mouse-events.md）。
    // タブバーはオーバーレイ表示にならない＝ラベルを重ねられるので、タブ側のラベルで代替する
    const browserActive = browserElByTabId.has(leaf.activeTabId);
    if (tileEl && !browserActive) {
      targets.push({
        el: tileEl,
        center: true,
        jump: () => {
          focusTileLocally(tileId);
          imeEl.focus({ preventScroll: true });
        },
      });
    }
    // タブが1つだけのタイルは、タブのラベルを出してもタイルのラベルと行き先が同じなので出さない
    // （appearance.tabBarが"auto"ならそもそもタブバーが重ね置きで隠れている）
    if (leaf.tabIds.length < 2 && !browserActive) continue;
    const barEl = tabBarElByTileId.get(tileId);
    for (const tabEl of barEl?.querySelectorAll<HTMLElement>("[data-hint-tab-id]") ?? []) {
      const tabId = tabEl.dataset["hintTabId"];
      if (!tabId) continue;
      targets.push({
        el: tabEl,
        center: false,
        jump: () => {
          switchToTab(tileId, tabId);
          imeEl.focus({ preventScroll: true });
        },
      });
    }
  }
  const rows = sidebarListEl.querySelectorAll<HTMLElement>(
    "[data-hint-workspace-id], [data-hint-board-id], [data-hint-popup-workspace-id]",
  );
  for (const rowEl of rows) {
    const workspaceId = rowEl.dataset["hintWorkspaceId"];
    if (workspaceId) {
      targets.push({
        el: rowEl,
        center: false,
        jump: () => activateSidebarWorkspace(workspaceId),
      });
      continue;
    }
    const popupWorkspaceId = rowEl.dataset["hintPopupWorkspaceId"];
    if (popupWorkspaceId) {
      targets.push({
        el: rowEl,
        center: false,
        jump: () => activateSidebarPopup(popupWorkspaceId),
      });
      continue;
    }
    const boardId = rowEl.dataset["hintBoardId"];
    const boardWorkspaceId = boardId ? workspaceIdOfBoard(boardId) : null;
    if (boardId && boardWorkspaceId) {
      targets.push({
        el: rowEl,
        center: false,
        jump: () => activateSidebarBoard(boardWorkspaceId, boardId),
      });
    }
  }
  return targets;
}

// ラベルはヒントに入った時点の座標で描くため、レイアウトが動いたら指し示す先がずれる。
// 描き直しはせず畳む（ウィンドウリサイズ・クリックのどちらもジャンプの意思表示ではないため）
window.addEventListener("resize", () => hintMode.exit());
document.addEventListener("mousedown", () => hintMode.exit());

// ---- キー入力 → タイル操作 or PTYバイト列 ----
document.addEventListener("keydown", (e) => {
  // IME変換中のキーはcompositionイベント側で処理する（keyCode 229はWebKitのIME通知）。
  // ただしmacOSのOption+英数字はデッドキー（Option+N/E/U/I等）もkeyCode 229で通知されるため、
  // Altを伴うkeydownはこのガードから除外する（除外しないとalt+nのようなdirectバインドが
  // 一度も発火しない）。実際に変換中かどうかはisComposingで判定できるのでそちらは残す
  if (e.isComposing || (e.keyCode === 229 && !e.altKey)) return;
  // ブラウザタブのURL入力欄編集中は、そのままネイティブのテキスト編集に任せる
  // （PTYへのバイト送信やタイル操作キーバインドに奪われないようにする）
  if (e.target instanceof HTMLInputElement) return;
  // 確認ダイアログ表示中はConfirmDialog内のonKeyDown（y/n/Esc）に処理を委ね、PTYへの入力や
  // 他のキーバインド発火を止める（inputEl判定と違いDialogContentはdiv要素のため上のガードでは拾えない）
  if (confirmDialogOpen) return;
  // 入力ダイアログ表示中も同様。入力欄自体は上のHTMLInputElement判定で拾えるが、
  // ボタンへフォーカスが移った状態のキー入力はここで止める
  if (promptDialogOpen) return;
  // 設定モーダル表示中も同様（閉じる・スクロール以外の操作を持たないため、打鍵はすべて捨ててよい）
  if (configDialogOpen) return;
  // ヒント表示中の打鍵はすべてラベルの絞り込み。ターミナルにも他のキーバインドにも渡さない
  if (hintMode.isActive()) {
    e.preventDefault();
    hintMode.handleKeydown(e);
    return;
  }

  // フォーカス中の要素がrenderでの差し替えごと消えると、focusoutが飛ばないままbodyへ落ちる。
  // ここまで来た打鍵はターミナルかキーバインドが受ける＝imeElがフォーカスを持っているべき状態なので、
  // 取りこぼした迷子をこの機会に拾い直す
  recoverImeFocus();

  const result = keybindResolver.handleKeydown(e);
  if (result.kind === "command") {
    e.preventDefault();
    handleTileCommand(result.command);
    return;
  }
  if (result.kind === "consumed") {
    // prefix入力後の2打目キー待ち・Escapeキャンセル・未割当キーの破棄など。
    // PTYには何も送らない（result.kind === "passthrough"の場合のみ下へ進む）
    e.preventDefault();
    return;
  }
  if (result.kind === "sendPrefix") {
    // コピーモード中はPTYへ打鍵を流さないので、prefixも送らない
    e.preventDefault();
    if (!currentTabId || copyModeTabIds.has(currentTabId)) return;
    const bytes = keyToBytes(e);
    if (bytes !== null) sendMessage("input", { tabId: currentTabId, data: bytes });
    return;
  }

  if (!currentTabId) return;

  // コピーモード中は、キーバインドに該当しなかったキーをPTYではなくbun側のコピーモードへ回す。
  // 修飾キー単体は無視する（Shiftを押した瞬間にコピーモードが反応してしまわないように）
  if (copyModeTabIds.has(currentTabId)) {
    // 検索文字列の入力中のペーストだけはブラウザのpasteイベントへ通す（下のpasteリスナが検索文字列へ回す）
    if (
      copyModeSearchTabIds.has(currentTabId) &&
      (e.metaKey || e.ctrlKey) &&
      e.key.toLowerCase() === "v"
    ) {
      return;
    }
    e.preventDefault();
    const keys = keyboardEventToCopyModeKeys(e);
    if (keys.length > 0) {
      sendMessage("copyModeKey", { tabId: currentTabId, keys, text: copyModeTextFromEvent(e) });
    }
    return;
  }

  const bytes = keyToBytes(e);
  if (bytes !== null) {
    e.preventDefault();
    sendMessage("input", { tabId: currentTabId, data: bytes });
  }
});

// キーバインド1回分のフォントサイズ増減量（px）。上下限のクランプ・実際の適用はbun側が担う
const FONT_SIZE_STEP = 1;

function handleTileCommand(cmd: TileCommand): void {
  // サイドバー開閉・ポップアップ開閉はbun側の状態を必要としないため、フォーカス中タイル無しでも動作させる
  if (cmd.type === "toggleSidebar") {
    toggleSidebar();
    return;
  }
  if (cmd.type === "cycleSidebarView") {
    cycleSidebarView(cmd.delta);
    return;
  }
  // ステータスバーの表示状態は全ウィンドウ共通でbun側が持つため、切り替えもbunへ任せる
  if (cmd.type === "toggleStatusBar") {
    sendMessage("toggleStatusBar");
    return;
  }
  if (cmd.type === "refreshStatusBar") {
    sendMessage("refreshStatusBar");
    return;
  }
  if (cmd.type === "showSidebarView") {
    showSidebarView(cmd.viewId);
    return;
  }
  if (cmd.type === "togglePopup") {
    togglePopup();
    return;
  }
  // ポップアップはタイルの外側の状態（ADR 0005）。編入先はbun側がフォーカス中タイルから決める
  if (cmd.type === "promotePopup") {
    sendMessage("promotePopup");
    return;
  }
  // ウィンドウ単位の操作もフォーカス中タイルに依存しない
  if (cmd.type === "closeWindow") {
    closeThisWindow();
    return;
  }
  if (cmd.type === "quitApp") {
    quitApp();
    return;
  }
  if (cmd.type === "commandPalette") {
    openCommandPalette();
    return;
  }
  // ジャンプ先はアクティブBoardの外（他ワークスペースのBoard行）にもあるため、
  // フォーカス中タイル無しでもヒントは出せる
  if (cmd.type === "jumpHint") {
    hintMode.enter(collectHintTargets());
    return;
  }
  // Board・ワークスペース単位の操作はフォーカス中タイルではなくアクティブBoard
  // （またはアクティブワークスペース）が対象なので、focusedTileIdのガードより手前で処理する
  if (cmd.type === "newBoard") {
    newBoardInActiveWorkspace();
    return;
  }
  if (cmd.type === "closeBoard") {
    closeActiveBoard();
    return;
  }
  if (cmd.type === "clearBoardStartup") {
    clearActiveBoardStartup();
    return;
  }
  if (cmd.type === "renameWorkspace") {
    openRenameActiveWorkspaceDialog();
    return;
  }
  if (cmd.type === "closeWorkspace") {
    closeActiveWorkspace();
    return;
  }
  if (cmd.type === "renameBoard") {
    openRenameActiveBoardDialog();
    return;
  }
  // ワークツリーの紐づけもアクティブBoardが対象。renameBoardと同じ理由でここで処理する
  if (cmd.type === "setBoardWorktree") {
    openSetActiveBoardWorktreeDialog();
    return;
  }
  // 作業フェーズもアクティブBoardが対象。renameBoardと同じ理由でここで処理する
  if (cmd.type === "pickBoardPhase") {
    openSetActiveBoardPhasePicker();
    return;
  }
  if (cmd.type === "setBoardPhase" || cmd.type === "clearBoardPhase") {
    if (activeBoardId) {
      sendMessage("setBoardPhase", {
        boardId: activeBoardId,
        phase: cmd.type === "setBoardPhase" ? cmd.phase : null,
      });
    }
    return;
  }
  // Boardの移動先選びもアクティブBoardが対象。renameBoardと同じくfocusedTileIdのガードより手前で処理する
  if (cmd.type === "moveBoardToWorkspace") {
    openMoveActiveBoardToWorkspacePicker();
    return;
  }
  if (cmd.type === "increaseFontSize") {
    sendMessage("zoomFontSize", { delta: FONT_SIZE_STEP });
    return;
  }
  if (cmd.type === "decreaseFontSize") {
    sendMessage("zoomFontSize", { delta: -FONT_SIZE_STEP });
    return;
  }
  if (cmd.type === "resetFontSize") {
    sendMessage("resetFontSizeZoom");
    return;
  }
  if (cmd.type === "reloadConfig") {
    sendMessage("reloadConfig");
    return;
  }
  if (cmd.type === "showConfig") {
    configDialogOpen = true;
    renderConfigDialog();
    return;
  }
  // niwa.keybindの関数ハンドラ。実際の処理はbun側（niwa-api.ts）で行うため、
  // ここではRPCで実行を依頼するだけでよい（focusedTileIdの有無に依存しない）
  if (cmd.type === "custom") {
    sendMessage("runKeybindHandler", { handlerId: cmd.handlerId });
    return;
  }
  if (!focusedTileId) return;
  switch (cmd.type) {
    case "split":
      sendMessage("splitTile", { tileId: focusedTileId, orientation: cmd.orientation });
      break;
    case "close":
      if (!currentTabId) return;
      sendMessage("closeTab", { tileId: focusedTileId, tabId: currentTabId });
      break;
    case "focus":
      sendMessage("focusDirection", { direction: cmd.direction });
      break;
    case "resize":
      sendMessage("resizeTileInDirection", { direction: cmd.direction });
      break;
    case "toggleZoom":
      sendMessage("toggleZoomTile", { tileId: focusedTileId });
      break;
    case "newTab":
      sendMessage("newTab", { tileId: focusedTileId });
      break;
    case "newBrowserTab":
      browserUrlAutoFocusDeadlineMs = performance.now() + BROWSER_URL_AUTO_FOCUS_WINDOW_MS;
      sendMessage("newBrowserTab", { tileId: focusedTileId });
      break;
    case "newCustomViewTab":
      sendMessage("newCustomViewTab", { tileId: focusedTileId });
      break;
    case "focusUrlBar":
      focusBrowserUrlInput(currentTabId);
      break;
    case "renameTab":
      openRenameFocusedTabDialog();
      break;
    case "restartTab": {
      if (!currentTabId) return;
      const tabId = currentTabId;
      openConfirmDialog("タブを再起動しますか？", "実行中のプロセスは強制終了されます。", () => {
        sendMessage("restartTab", { tabId });
      });
      break;
    }
    case "cycleTab": {
      if (!lastLayout) return;
      const leaf = findNode(lastLayout, focusedTileId);
      if (!leaf || leaf.kind !== "leaf" || leaf.tabIds.length < 2) return;
      const tabId = nextTabId(leaf, cmd.delta);
      setActiveTabLocally(focusedTileId, tabId);
      currentTabId = tabId;
      sendMessage("switchTab", { tileId: focusedTileId, tabId });
      break;
    }
    case "newWorkspace":
      sendMessage("newWorkspace");
      break;
    case "newWindow":
      sendMessage("newWindow");
      break;
    case "switchBoard": {
      if (!activeBoardId || boardIds.length < 2) return;
      const index = boardIds.indexOf(activeBoardId);
      const len = boardIds.length;
      const boardId = boardIds[(index + cmd.delta + len) % len];
      sendMessage("switchBoard", { boardId });
      break;
    }
    case "switchWorkspace": {
      if (!activeWorkspaceId || workspaceIds.length < 2) return;
      const index = workspaceIds.indexOf(activeWorkspaceId);
      const len = workspaceIds.length;
      const workspaceId = workspaceIds[(index + cmd.delta + len) % len];
      sendMessage("switchWorkspace", { workspaceId });
      break;
    }
    case "moveBoard": {
      if (!activeBoardId || boardIds.length < 2) return;
      const index = boardIds.indexOf(activeBoardId);
      if (index === -1) return;
      // switchBoardと違い端では巡回しない（並び替えは端で止まる方が結果を予測しやすい）
      const toIndex = index + cmd.delta;
      if (toIndex < 0 || toIndex >= boardIds.length) return;
      sendMessage("moveBoard", { boardId: activeBoardId, toIndex });
      break;
    }
    case "moveWorkspace": {
      if (!activeWorkspaceId || workspaceIds.length < 2) return;
      const index = workspaceIds.indexOf(activeWorkspaceId);
      if (index === -1) return;
      // switchWorkspaceと違い端では巡回しない（並び替えは端で止まる方が結果を予測しやすい）
      const toIndex = index + cmd.delta;
      if (toIndex < 0 || toIndex >= workspaceIds.length) return;
      sendMessage("moveWorkspace", { workspaceId: activeWorkspaceId, toIndex });
      break;
    }
    case "copySelection": {
      const text = window.getSelection()?.toString();
      if (text) sendMessage("copySelection", { text });
      break;
    }
    case "copyMode": {
      if (!currentTabId) return;
      const termEl = termElByTabId.get(currentTabId);
      enterCopyMode(currentTabId, termEl ? saveTermSelection(termEl) : null);
      break;
    }
    case "pasteClipboard":
      if (!currentTabId) return;
      sendMessage("pasteFromClipboard", { tabId: currentTabId });
      break;
    case "scrollPage": {
      if (!currentTabId) return;
      const rows = visibleRows(currentTabId);
      sendMessage("scroll", {
        tabId: currentTabId,
        deltaLines: cmd.direction === "up" ? -rows : rows,
      });
      break;
    }
    case "scrollToEdge":
      if (!currentTabId) return;
      sendMessage(cmd.edge === "top" ? "scrollToTop" : "scrollToBottom", { tabId: currentTabId });
      break;
    case "jumpPrompt":
      if (!currentTabId) return;
      sendMessage("jumpPrompt", { tabId: currentTabId, direction: cmd.direction });
      break;
  }
}

// ---- IME（composition）----
let composing = false;

/**
 * 未確定文字列の表示とimeElに許す幅の上限（カーソル位置からタイルの右端まで）。
 *
 * タイルをはみ出して広げると、はみ出したキャレットを見せようとしたブラウザがbodyごと
 * 横スクロールし、サイドバーやタイル全体が左へずれる（Chromium実測で、画面外へ741px
 * 広げるとbody.scrollLeftが741になる）。代わりにタイル幅を超えた分の未確定文字列は
 * 表示されず、候補ウィンドウの位置もずれる（タイルを広げるか早めに確定するしかない）。
 */
function imeMaxWidth(): number {
  const termEl = currentTabId ? termElByTabId.get(currentTabId) : undefined;
  const rightEdge = (termEl ?? screenEl).getBoundingClientRect().right;
  return Math.max(cellWidth, Math.floor(rightEdge - imeEl.getBoundingClientRect().left));
}

/**
 * imeElの幅を未確定文字列に合わせる。
 *
 * imeElが未確定文字列より狭いままだとtextareaの中身が横スクロールし、ブラウザがOSのIMEへ
 * 通知する未確定文字の矩形が1文字ぶんずつ左へずれていく（Chromium実測で13px/文字。表示は
 * 自前のcompositionElなのでずれるのは候補ウィンドウだけ）。幅を実際の未確定文字列に合わせて
 * 横スクロールを起こさせないことで、候補ウィンドウをカーソル位置へ留める。
 */
function syncImeWidth(): void {
  const maxWidth = imeMaxWidth();
  compositionEl.style.maxWidth = `${maxWidth}px`;
  const width = Math.ceil(compositionEl.getBoundingClientRect().width) + cellWidth;
  imeEl.style.width = `${Math.max(2, Math.min(width, maxWidth))}px`;
}

imeEl.addEventListener("compositionstart", () => {
  composing = true;
  compositionEl.textContent = "";
  compositionEl.style.display = "block";
  syncImeWidth();
});

imeEl.addEventListener("compositionupdate", (e) => {
  compositionEl.textContent = e.data;
  syncImeWidth();
});

imeEl.addEventListener("compositionend", (e) => {
  composing = false;
  compositionEl.style.display = "none";
  compositionEl.textContent = "";
  compositionEl.style.maxWidth = "";
  imeEl.style.width = "";
  imeEl.value = "";
  if (e.data && currentTabId) {
    if (sendTextToCopyModeSearch(currentTabId, e.data)) return;
    sendMessage("input", { tabId: currentTabId, data: e.data });
  }
});

/**
 * コピーモードの検索文字列を入力中なら、確定した文字列を1文字ずつコピーモードへ送る（送ったらtrue）。
 * bun側のコピーモードはキー単位でしか受け取らないため、IME確定・ペーストもここでキー列へ均す
 */
function sendTextToCopyModeSearch(tabId: TabId, text: string): boolean {
  if (!copyModeSearchTabIds.has(tabId)) return false;
  for (const ch of text) {
    sendMessage("copyModeKey", { tabId, keys: [], text: ch });
  }
  return true;
}

// composition外でtextareaに入った入力の保険（dead key等）。二重送信はcomposingフラグで防ぐ
imeEl.addEventListener("input", (e) => {
  if (composing || (e as InputEvent).isComposing) return;
  if (imeEl.value && currentTabId) {
    sendMessage("input", { tabId: currentTabId, data: imeEl.value });
    imeEl.value = "";
  }
});

let imeFocusRecoveryScheduled = false;

/**
 * キー入力の受け口(imeEl)からフォーカスが外れたままなら戻す。
 *
 * 各UIの閉じ処理でもimeElへ戻しているが、対象が変わらないときの早期returnやRadixの
 * フォーカス復帰との前後関係で取りこぼすことがある。取りこぼすとASCIIだけ打てて日本語入力が
 * できない状態が残り続けるため、最後の砦としてここで一元的に拾い直す。
 * 詳細: docs/known-issues/chromium-disables-ime-when-focus-leaves-textarea.md
 */
function recoverImeFocus(): void {
  const selection = window.getSelection();
  const state = {
    active: document.activeElement,
    hasSelection: selection != null && !selection.isCollapsed,
    selectionDragging,
    documentFocused: document.hasFocus(),
  };
  if (!shouldRecoverImeFocus(state)) return;
  imeEl.focus({ preventScroll: true });
}

// Radixのフォーカス復帰・Reactの再renderはfocusoutより後に走るため、activeElementが
// 落ち着いてから判定する。連続して飛ぶfocusoutは1回にまとめる
document.addEventListener("focusout", () => {
  if (imeFocusRecoveryScheduled) return;
  imeFocusRecoveryScheduled = true;
  setTimeout(() => {
    imeFocusRecoveryScheduled = false;
    recoverImeFocus();
  }, 0);
});

// ---- ペースト（Cmd+V）----
document.addEventListener("paste", (e) => {
  // ブラウザタブのURL入力欄ではネイティブのペーストに任せる
  if (e.target instanceof HTMLInputElement) return;
  e.preventDefault();
  const text = e.clipboardData?.getData("text/plain");
  if (!text || !currentTabId) return;
  if (sendTextToCopyModeSearch(currentTabId, text)) return;
  sendMessage("paste", { tabId: currentTabId, data: text });
});

// ---- フォーカスルーティング（クリックされたタイル/タブへ切り替える）----
function focusTileLocally(tileId: TileId): void {
  if (tileId === focusedTileId) return;
  focusedTileId = tileId;
  currentTabId = activeTabByTile.get(tileId) ?? null;
  updateFocusHighlight();
  sendMessage("focusTile", { tileId });
}

/** アクティブワークスペース内でのタブ切替をローカル即時反映＋RPC送信する（タブボタン・サイドバー共通） */
function switchToTab(tileId: TileId, tabId: TabId): void {
  setActiveTabLocally(tileId, tabId);
  focusTileLocally(tileId);
  currentTabId = tabId;
  sendMessage("switchTab", { tileId, tabId });
}

/**
 * サイドバーのポップアップ行クリック。非アクティブワークスペースなら先に切り替え、
 * 最小化（非表示）中なら再表示する。既に表示中ならフォーカスを移すだけ
 */
function activateSidebarPopup(workspaceId: WorkspaceId): void {
  if (workspaceId !== activeWorkspaceId) {
    sendMessage("switchWorkspace", { workspaceId });
  }
  const entry = lastWorkspaces.find((w) => w.workspaceId === workspaceId);
  const popup = entry?.popup;
  if (popup && !popup.visible) {
    sendMessage("togglePopupVisibility");
  }
  imeEl.focus({ preventScroll: true });
}

tileTreeEl.addEventListener("mousedown", (e) => {
  const target = e.target as HTMLElement;
  const tileEl = target.closest<HTMLElement>(".tile");
  const tileId = tileEl?.dataset["tileId"];
  if (!tileId) return;

  if (target.closest<HTMLElement>(".browser-toolbar")) {
    // URL入力欄クリック時にimeElへフォーカスを奪うと編集できなくなるため、
    // フォーカスハイライトの更新だけ行いネイティブのフォーカス遷移に任せる
    focusTileLocally(tileId);
    return;
  }

  focusTileLocally(tileId);
  // テキスト選択（コピー用ドラッグ）を妨げないようフォーカスだけ移す。
  // 選択が残っている状態でtextareaへフォーカスを移すとその選択は消えるため、選択範囲の
  // 右クリック（メニューを開く操作）では触らない。押下より後のcontextmenuで対象を失う
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed) return;
  imeEl.focus({ preventScroll: true });
});

// Chromiumはmousedownの既定動作で「クリック先の最も近いフォーカス可能な祖先」へフォーカスを移し、
// 見つからなければフォーカスを外す。.termはフォーカス不能なため、mousedownリスナー内で
// imeEl.focus()しても既定動作に上書きされ、document.activeElementはbodyになる。
// documentレベルのkeydownは動くのでASCIIは打てるが、編集可能要素にフォーカスが無いと
// ChromiumはOSのIMEを無効にするため日本語入力だけができなくなる。
// 既定動作が終わったmouseupで入れ直す。ドラッグ選択中（選択が残っている）は選択を壊すため触らない。
// ブラウザタブのツールバー（URL入力欄）はmousedown側と同じくネイティブのフォーカス遷移に任せる
// （ここで奪い返すとURL欄をクリックしても入力できない）
// 右ボタンでは入れ直さない。macOSのWebKitはcontextmenuを押下時に発火させるため、選択範囲の
// メニューは離す前に開いていることがあり、離した時点でフォーカスを奪うとメニューが閉じる。
// メニューがフォーカスを取ると選択は解除されるので、下の選択の有無の判定では止められない
tileTreeEl.addEventListener("mouseup", (e) => {
  if (e.button === 2) return;
  if ((e.target as HTMLElement).closest(".browser-toolbar")) return;
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed) return;
  imeEl.focus({ preventScroll: true });
});

/** ノードがターミナル出力（.term）の中にあるか。テキストノードは親要素から辿る */
function isInTerminal(node: Node | null): boolean {
  const el = node instanceof Element ? node : node?.parentElement;
  return el?.closest(".term") != null;
}

// mouse.copyOnSelect: 選択が確定した時点でクリップボードへ入れる。両端が.term内にある選択に
// 限ることで、サイドバー・コマンドパレット等のUI文字列を掴んだだけでクリップボードを
// 上書きしないようにする。タイル・popup双方に効かせるためdocumentレベルで委譲する
document.addEventListener("mouseup", () => {
  if (!mouseConfig.copyOnSelect) return;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return;
  if (!isInTerminal(selection.anchorNode) || !isInTerminal(selection.focusNode)) return;
  const text = selection.toString();
  if (text) sendMessage("copySelection", { text });
});

// mouse.copyModeOnSelect: ドラッグ選択を終えたらその範囲を選んだ状態でコピーモードへ入る。
// copyOnSelectのリスナーより後に登録しているので、両方有効ならコピーしてから入る
// （入るとDOMの選択を消すため、順序が逆だとコピーする選択が無くなる）
document.addEventListener("mouseup", (e) => {
  if (!mouseConfig.copyModeOnSelect || e.button !== 0) return;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return;
  const tabId = selectionTabId(null, selection);
  const termEl = tabId === null ? undefined : termElByTabId.get(tabId);
  if (tabId === null || !termEl) return;
  const saved = saveTermSelection(termEl);
  if (saved) enterCopyMode(tabId, saved);
});

// ---- 選択範囲の右クリックメニュー ----
// 組み込みの「コピー」「コピーモードで続ける」に加え、設定のmouse.selectionMenuが返した項目を並べる。
// 項目の組み立てはbun側（ユーザーの関数）で走るため、RPCで問い合わせてから開く
const selectionMenuRoot = createMemoRoot(selectionMenuRootEl, "selection-menu");
let selectionMenuOpen = false;
let selectionMenuX = 0;
let selectionMenuY = 0;
let selectionMenuText = "";
let selectionMenuTabId: TabId | null = null;
let selectionMenuItems: SelectionMenuUserItem[] = [];
// 問い合わせ中に右クリックし直された・閉じられた場合に、遅れて届いた結果で開かないための世代番号
let selectionMenuRequestId = 0;

// WebKitは選択を含まない要素へフォーカスが移ると選択そのものを解除するため、メニューが
// フォーカスを取った時点で選択範囲の描画が消える。メニューのキー操作にはフォーカスが要るので
// 選択を保つのは諦め、開いている間は控えた範囲をCSS Custom Highlight APIで塗って代わりに見せる
const SELECTION_MENU_HIGHLIGHT = "selection-menu";
let selectionMenuRange: Range | null = null;

function showSelectionMenuHighlight(range: Range): void {
  selectionMenuRange = range;
  CSS.highlights.set(SELECTION_MENU_HIGHLIGHT, new Highlight(range));
}

function hideSelectionMenuHighlight(): void {
  if (!selectionMenuRange) return;
  selectionMenuRange = null;
  CSS.highlights.delete(SELECTION_MENU_HIGHLIGHT);
}

/** 塗っている範囲が.termの中にあれば、innerHTMLの差し替えで失う前に位置を控える */
function saveSelectionMenuRange(termEl: HTMLElement): SavedTermSelection | null {
  const range = selectionMenuRange;
  if (!range) return null;
  return saveTermRange(
    termEl,
    { node: range.startContainer, offset: range.startOffset },
    { node: range.endContainer, offset: range.endOffset },
  );
}

function restoreSelectionMenuRange(termEl: HTMLElement, saved: SavedTermSelection): void {
  const moved = remapTermRange(termEl, saved);
  if (!moved) {
    hideSelectionMenuHighlight();
    return;
  }
  const range = document.createRange();
  range.setStart(moved.anchor.node, moved.anchor.offset);
  range.setEnd(moved.focus.node, moved.focus.offset);
  showSelectionMenuHighlight(range);
}

function renderSelectionMenu(): void {
  selectionMenuRoot.renderOnEvent(
    createElement(SelectionMenu, {
      open: selectionMenuOpen,
      x: selectionMenuX,
      y: selectionMenuY,
      items: selectionMenuItems,
      onCopy: () => {
        if (selectionMenuText) sendMessage("copySelection", { text: selectionMenuText });
        closeSelectionMenu();
      },
      onCopyMode: () => {
        const tabId = selectionMenuTabId;
        const termEl = tabId === null ? undefined : termElByTabId.get(tabId);
        // 閉じると塗っている範囲を捨てるので、その前に控える。範囲は前→後ろに正規化されているため
        // ドラッグの向きは失われ、カーソルはいつも後ろ側の端に置かれる
        const saved = termEl ? saveSelectionMenuRange(termEl) : null;
        closeSelectionMenu();
        if (tabId !== null && saved) enterCopyMode(tabId, saved);
      },
      onSelectItem: (id: string) => {
        sendMessage("runSelectionMenuItem", { id });
        closeSelectionMenu();
      },
      onClose: () => closeSelectionMenu(),
    }),
  );
}

function closeSelectionMenu(): void {
  selectionMenuRequestId++;
  if (!selectionMenuOpen) return;
  selectionMenuOpen = false;
  selectionMenuItems = [];
  hideSelectionMenuHighlight();
  renderSelectionMenu();
  imeEl.focus({ preventScroll: true });
}

async function openSelectionMenu(tabId: TabId, text: string, x: number, y: number): Promise<void> {
  const requestId = ++selectionMenuRequestId;
  let items: SelectionMenuUserItem[] = [];
  try {
    items = (await rpc.request.selectionMenuItems({ tabId, text })).items;
  } catch (err) {
    sendMessage("log", { msg: `[warn] selectionMenuItems failed: ${String(err)}` });
  }
  if (requestId !== selectionMenuRequestId) return;
  // 問い合わせ中に描画が差し替わっても選択は保たれるので、控えるのはメニューを開く直前でよい
  const selection = window.getSelection();
  if (selection && selection.rangeCount > 0 && !selection.isCollapsed) {
    showSelectionMenuHighlight(selection.getRangeAt(0).cloneRange());
  }
  selectionMenuOpen = true;
  selectionMenuX = x;
  selectionMenuY = y;
  selectionMenuText = text;
  selectionMenuTabId = tabId;
  selectionMenuItems = items;
  renderSelectionMenu();
}

/**
 * 選択のあるターミナルのtabIdを引く。右クリック位置が選択範囲の外（行末の余白等）でも
 * 開けるよう、イベント対象で引けなければ選択の起点から辿る
 */
function selectionTabId(target: EventTarget | null, selection: Selection): TabId | null {
  const fromTarget = findTerminalAt(target);
  if (fromTarget) return fromTarget.tabId;
  const anchor = selection.anchorNode;
  const el = anchor instanceof Element ? anchor : anchor?.parentElement;
  return findTerminalAt(el ?? null)?.tabId ?? null;
}

document.addEventListener("contextmenu", (e) => {
  const selection = window.getSelection();
  const hasTermSelection =
    selection !== null &&
    !selection.isCollapsed &&
    isInTerminal(selection.anchorNode) &&
    isInTerminal(selection.focusNode);
  if (hasTermSelection) {
    const tabId = selectionTabId(e.target, selection);
    const text = selection.toString();
    if (tabId !== null && text) {
      e.preventDefault();
      void openSelectionMenu(tabId, text, e.clientX, e.clientY);
      return;
    }
  }
  // マウスレポート中の右クリックはアプリへ渡すので、webview既定のコンテキストメニューは出さない
  if (e.shiftKey) return;
  const hit = findTerminalAt(e.target);
  if (!hit || !isMouseTracking(hit.tabId)) return;
  e.preventDefault();
});

// ---- タブの端に出るホバーボタン（設定のhoverButtons）----
// 取っ手・帯の判定・パネルの組み立てはhover-buttons.tsが持ち、ここはRPCとの繋ぎ込みだけを行う。
// 項目の組み立てはbun側（ユーザーの関数）で走るため、枠を開くたびにRPCで問い合わせる

const hoverButtons = createHoverButtons({
  fetchItems: async (tabId, buttonId) => {
    try {
      return (await rpc.request.hoverButtonItems({ tabId, buttonId })).items;
    } catch (err) {
      sendMessage("log", { msg: `[warn] hoverButtonItems failed: ${String(err)}` });
      return [];
    }
  },
  runItem: (tabId, buttonId, id) => {
    sendMessage("runHoverButtonItem", { tabId, buttonId, id });
  },
  refocusTerminal: () => {
    imeEl.focus({ preventScroll: true });
  },
  tabContentOf: (tabId) => tabContentElByTabId.get(tabId),
});

document.addEventListener("mousemove", (e) => {
  hoverButtons.handleMouseMove(e);
});

// ウィンドウの外へ抜けるとmousemoveが来なくなり、出したままのパネルが残る
document.documentElement.addEventListener("mouseleave", () => {
  hoverButtons.handleMouseLeave();
});

// ---- ウィンドウ下端のステータスバー（設定のstatusBar）----
// 部品の値はbun側（ユーザーのrender関数）で評価されて届く。ここはbuiltin:modeの元になる
// キー入力のモードを渡すのと、押された部品をbunへ伝える繋ぎ込みだけを行う

function currentStatusBarMode(): StatusBarMode {
  if (keybindResolver.isAwaitingSecondKey()) return "prefix";
  if (currentTabId !== null && copyModeTabIds.has(currentTabId)) return "copy";
  return "normal";
}

const statusBar = createStatusBar({
  container: document.getElementById("status-bar")!,
  getMode: currentStatusBarMode,
  runItem: (id) => {
    sendMessage("runStatusBarItem", { id });
  },
  refocusTerminal: () => {
    imeEl.focus({ preventScroll: true });
  },
});

// ---- 素DOM側（ステータスバー・ホバーボタン）の共有ツールチップ ----
const domTooltipRoot = createMemoRoot(domTooltipRootEl, "dom-tooltip");
installDomTooltip((state) => domTooltipRoot.renderOnEvent(createElement(DomTooltip, state)));

// prefixキー・2打目キーはbunへ届かず描画も起きないため、打鍵のたびに見直す。
// 本体のkeydownリスナより後に登録しているので、この時点で待ち状態は更新済み
document.addEventListener("keydown", () => {
  statusBar.refreshMode();
});

// ---- ターミナル出力の中のリンク ----
// OSC 8ハイパーリンク（フォーマッタが<a href>として出力する）と、link.rulesの正規表現で
// 画面テキストから見つけた素のURLの両方を、修飾キー＋クリックで開く。修飾キーを要求するのは、
// TUIアプリへのマウスレポート・テキスト選択と同じ左クリックを取り合わないため。
// 素のURLは描画HTMLへ手を入れず、見つけた桁の範囲へ下線を重ねるだけにする（link-detect.ts参照）

function linkModifierHeld(
  e: Pick<MouseEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
): boolean {
  switch (linkConfig.modifier) {
    case "cmd":
      return e.metaKey;
    case "ctrl":
      return e.ctrlKey;
    case "alt":
      return e.altKey;
    case "shift":
      return e.shiftKey;
  }
}

/** 描画済みテキストの行分割。.termのinnerHTML差し替えまでは同じ内容を使い回す */
function termLines(tabId: TabId, termEl: HTMLElement): string[] {
  const cached = termLinesByTabId.get(tabId);
  if (cached) return cached;
  const lines = (termEl.textContent ?? "").split("\n");
  termLinesByTabId.set(tabId, lines);
  return lines;
}

/** ビューポート座標のセルに乗っている素のURLを引く。OSC 8のリンクはHTML側の<a>が持つので対象外 */
function linkAtPoint(
  target: EventTarget | null,
  clientX: number,
  clientY: number,
): { tabId: TabId; termEl: HTMLDivElement; span: LinkSpan; row: number } | null {
  if (compiledLinkRules.length === 0) return null;
  const hit = findTerminalAt(target);
  if (!hit) return null;
  const rect = hit.termEl.getBoundingClientRect();
  const col = Math.floor((clientX - rect.left) / cellWidth);
  const row = Math.floor((clientY - rect.top) / cellHeight);
  const line = termLines(hit.tabId, hit.termEl)[row];
  if (line === undefined) return null;
  const span = findLinkAt(line, col, compiledLinkRules);
  return span ? { ...hit, span, row } : null;
}

function hideLinkHighlight(): void {
  linkHoverTermEl?.classList.remove("link-hover");
  linkHoverTermEl = null;
  linkHighlightEl.hidden = true;
}

/** 素のURLに下線を重ねる。.termの位置を原点にしたセル座標を画面座標へ直す */
function showLinkHighlight(termEl: HTMLDivElement, row: number, span: LinkSpan): void {
  const rect = termEl.getBoundingClientRect();
  linkHighlightEl.style.left = `${rect.left + span.startCol * cellWidth}px`;
  linkHighlightEl.style.top = `${rect.top + row * cellHeight}px`;
  linkHighlightEl.style.width = `${(span.endCol - span.startCol) * cellWidth}px`;
  linkHighlightEl.style.height = `${cellHeight}px`;
  linkHighlightEl.hidden = false;
  if (linkHoverTermEl === termEl) return;
  linkHoverTermEl?.classList.remove("link-hover");
  termEl.classList.add("link-hover");
  linkHoverTermEl = termEl;
}

/** 修飾キーの状態と最後のマウス位置から下線を出し直す。打鍵・再描画のどちらからも呼ぶ */
function refreshLinkHover(): void {
  if (!linkModifierDown) {
    hideLinkHighlight();
    return;
  }
  const hit = linkAtPoint(lastMouseTarget, lastMouseClientX, lastMouseClientY);
  if (!hit) {
    hideLinkHighlight();
    return;
  }
  showLinkHighlight(hit.termEl, hit.row, hit.span);
}

/** イベント位置のリンク。OSC 8の<a>を優先し、無ければlink.rulesで見つけた素のURLを返す */
function linkAtEvent(e: MouseEvent): { tabId: TabId; url: string; text: string } | null {
  const hit = findTerminalAt(e.target);
  if (!hit) return null;
  const anchor = (e.target as HTMLElement).closest<HTMLAnchorElement>(".term a[href]");
  if (anchor) return { tabId: hit.tabId, url: anchor.href, text: anchor.textContent ?? "" };
  const span = linkAtPoint(e.target, e.clientX, e.clientY)?.span;
  return span ? { tabId: hit.tabId, url: span.url, text: span.text } : null;
}

document.addEventListener("mousemove", (e) => {
  lastMouseTarget = e.target;
  lastMouseClientX = e.clientX;
  lastMouseClientY = e.clientY;
  linkModifierDown = linkModifierHeld(e);
  refreshLinkHover();
});

// マウスを動かさずに修飾キーを押し下げ・解放した場合も下線を追従させる
function handleLinkModifierKey(e: KeyboardEvent): void {
  const held = linkModifierHeld(e);
  if (held === linkModifierDown) return;
  linkModifierDown = held;
  refreshLinkHover();
}
document.addEventListener("keydown", handleLinkModifierKey);
document.addEventListener("keyup", handleLinkModifierKey);
// ウィンドウが後ろへ回ると修飾キーの解放が届かないため、押しっぱなし扱いのまま残さない
window.addEventListener("blur", () => {
  linkModifierDown = false;
  hideLinkHighlight();
});

// documentレベルで委譲し、タイル・popup両方のターミナル出力内リンクをまとめて扱う。
// 開く判断はclickではなくmouseupで行う: WebView2はOSC 8の<a>上でのctrl+クリックを
// 「新しいウィンドウで開く」操作として自前で処理し、clickイベントをDOMへ配らない
// （mousedown/mouseupは届く）。詳細: docs/known-issues/webview2-swallows-ctrl-click-on-anchor.md
document.addEventListener("mouseup", (e) => {
  const link = pressedLink;
  pressedLink = null;
  if (!link || e.button !== 0 || !linkModifierHeld(e)) return;
  // ドラッグでのテキスト選択の終端では開かない（選択解除も兼ねて素通りさせる）
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed) return;
  // 押した位置と離した位置が同じリンクの時だけ開く
  if (linkAtEvent(e)?.url !== link.url) return;
  sendMessage("openLink", { tabId: link.tabId, url: link.url, text: link.text });
  hideLinkHighlight();
  imeEl.focus({ preventScroll: true });
});

// ターミナル出力の<a>はniwaterm側で開くので、webview自体を遷移させる既定の動作は常に止める
// （修飾キー無しのクリックはどこへも遷移させず、選択・マウスレポートだけを通す）
document.addEventListener("click", (e) => {
  if ((e.target as HTMLElement).closest(".term a[href]")) e.preventDefault();
});

// ---- タブD&D（タイルの中央へドロップでそのタイルへ移動、端へドロップでタイルを分割）----
let dragOverTileEl: HTMLElement | null = null;

function clearTabDragOver(): void {
  dragOverTileEl?.classList.remove("drag-over");
  dragOverTileEl?.removeAttribute("data-drop-zone");
  dragOverTileEl = null;
}

/**
 * タブバー上は端の帯の判定に入れず常に中央（タブ移動）扱いにする。タブバーはタイル高さの
 * ごく一部しか占めないため、そのままでは上端の帯へまるごと収まって分割になってしまう
 */
function dropZoneAt(tileEl: HTMLElement, e: DragEvent): TileDropZone {
  if ((e.target as HTMLElement).closest(".tab-bar")) return "center";
  const rect = tileEl.getBoundingClientRect();
  return resolveTileDropZone(e.clientX - rect.left, e.clientY - rect.top, rect);
}

tileTreeEl.addEventListener("dragover", (e) => {
  if (!e.dataTransfer?.types.includes(TAB_DRAG_MIME)) return;
  const tileEl = (e.target as HTMLElement).closest<HTMLElement>(".tile");
  if (!tileEl) return;
  // ブラウザ既定動作（drop不可）を上書きし、このタイル上でのdropを許可する
  e.preventDefault();
  e.dataTransfer.dropEffect = "move";
  if (dragOverTileEl !== tileEl) {
    clearTabDragOver();
    tileEl.classList.add("drag-over");
    dragOverTileEl = tileEl;
  }
  tileEl.dataset["dropZone"] = dropZoneAt(tileEl, e);
});
tileTreeEl.addEventListener("dragleave", (e) => {
  // tileTreeEl自体から出た場合のみ解除する（子要素間の行き来ではdragOverTileElを維持する）
  if (dragOverTileEl && !tileTreeEl.contains(e.relatedTarget as Node)) clearTabDragOver();
});
tileTreeEl.addEventListener("drop", (e) => {
  const raw = e.dataTransfer?.getData(TAB_DRAG_MIME);
  const tileEl = (e.target as HTMLElement).closest<HTMLElement>(".tile");
  const zone = tileEl ? dropZoneAt(tileEl, e) : "center";
  clearTabDragOver();
  if (!raw || !tileEl) return;
  e.preventDefault();
  const targetTileId = tileEl.dataset["tileId"];
  if (!targetTileId) return;
  let payload: TabDragPayload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return;
  }
  const split = splitForDropZone(zone);
  if (split) {
    // 分割で生まれるタイルのidはbun側の採番なので、フォーカス表示の反映は次のrenderに任せる
    sendMessage("moveTabToSplit", {
      fromTileId: payload.fromTileId,
      tabId: payload.tabId,
      targetTileId,
      orientation: split.orientation,
      placement: split.placement,
    });
  } else {
    if (payload.fromTileId === targetTileId) return;
    focusTileLocally(targetTileId);
    sendMessage("moveTab", {
      fromTileId: payload.fromTileId,
      tabId: payload.tabId,
      toTileId: targetTileId,
    });
  }
  imeEl.focus({ preventScroll: true });
});
// ドロップに至らずドラッグが終了した場合（Escapeでのキャンセル等）もハイライトを解除する
document.addEventListener("dragend", clearTabDragOver);

window.addEventListener("focus", () => {
  sendMessage("windowFocusChanged", { focused: true });
  delete document.documentElement.dataset["windowBlurred"];
  // 他アプリでシステム設定を変えたりマウスを抜き差ししたりすると、スクロールバーの型が変わりうる
  syncScrollbarMode();
  // URL入力欄編集中に他アプリへ切替→復帰すると、windowのfocusイベントで
  // imeElへフォーカスを奪われ編集が中断してしまうため、その場合はスキップする
  if (document.activeElement instanceof HTMLInputElement) return;
  imeEl.focus({ preventScroll: true });
});
// prefix入力後の2打目キー待ち中にウィンドウのフォーカスが外れると、復帰後の最初のキー入力が
// 意図せず2打目キーとして解釈されてしまうため、フォーカス喪失時に待ち状態を解除する
window.addEventListener("blur", () => {
  sendMessage("windowFocusChanged", { focused: false });
  // index.cssでアニメーションを止める目印。ウィンドウが見えている限りWebViewは描画を間引かないため
  document.documentElement.dataset["windowBlurred"] = "";
  keybindResolver.reset();
  statusBar.refreshMode();
});
imeEl.focus({ preventScroll: true });

// ---- 起動 ----
setupPalette();
syncScrollbarMode();
applyAppearance(defaultAppearance);
applySidebarWidth(sidebarWidth);
attachSidebarDividerDrag();
attachPopupDrags();
applySidebarVisibility();
measureCell();
renderCommandPalette();
renderConfigDialog();
sendMessage("ready");
// 他アプリの裏で起動した場合もベルの通知判定が合うよう、初期のフォーカス状態を伝える
sendMessage("windowFocusChanged", { focused: document.hasFocus() });

// Electrobunのwebview→bun RPCは`ws://127.0.0.1:<port>/socket`のWebSocketで飛び、そのポートは
// ネイティブ層(ElectrobunCore.dll)が50000から上へ空きを探して決める。ところがWindowsは既に
// listen中のポートへの重複bindが成功してしまうため、niwaterm-wipとniwaterm-dailyを同時に
// 起動すると、後発側は「誰も接続してこない死んだlistener」を掴み、そのwebviewは先発側の
// アプリのbunプロセスへ繋がってしまう。readyもresizeも別インスタンスに吸われて消えるため、
// 初回renderが来ない→.term要素が生成されない→ResizeObserverが発火しない→board.tsの
// pendingSpawnが永久に消化されず、ターミナルが1文字も描画されない状態になる。
// ポート番号をずらす方向は原理的に効かない（何番へ押し出しても同じ重複bindが起きる）ので、
// 一定時間bunからの応答が無ければソケットを閉じ、Electroviewが持つプロセス内の
// フォールバック経路(__electrobunHostBridge = WebView2のhostObject)へ逃がす。単独起動なら
// 応答が即座に来てこのタイマーは空振りするため、通常経路の性能には影響しない。
// 詳細: docs/known-issues/electrobun-rpc-socket-port-collision-on-windows.md
const HOST_RPC_FALLBACK_TIMEOUT_MS = 1500;
setTimeout(() => {
  if (hostRpcReplyReceived) return;
  // close()した時点でreadyStateがOPENでもCONNECTINGでもなくなり、以降のsendは
  // Electroview側で自動的にネイティブブリッジ経由になる
  electroview.hostSocket?.close();
  sendMessage("log", { msg: "host rpc socket had no reply; fell back to the native bridge" });
  sendMessage("ready");
}, HOST_RPC_FALLBACK_TIMEOUT_MS);
window.addEventListener("error", (e) => {
  sendMessage("log", { msg: `error: ${e.message}` });
});
