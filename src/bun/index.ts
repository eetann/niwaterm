import { homedir } from "node:os";
import Electrobun, {
  ApplicationMenu,
  BrowserView,
  BrowserWindow,
  type RPCSchema,
  Screen,
  Utils,
} from "electrobun/bun";
import type { PopupGeometry } from "../core/popup-geometry";
import { APP_VARIANT } from "./app-variant.generated";
import {
  type CompiledCopyModeKeymap,
  compileCopyModeKeymap,
  type KeybindingsConfig,
  type LayoutsConfig,
  type NiwaBellEvent,
  type NiwaBellHandler,
  type NiwaLinkEvent,
  type NiwaLinkHandler,
  type NiwaNotifyOptions,
  type ResolvedAppearanceConfig,
  type ResolvedBoardConfig,
  type ResolvedBoardPhase,
  type ResolvedBrowserConfig,
  type ResolvedCommandTemplateConfig,
  type CommandTemplateContext,
  type HoverButtonContext,
  type HoverButtonPosition,
  type ResolvedCustomViewConfig,
  type ResolvedHoverButtonConfig,
  type ResolvedLinkConfig,
  type ResolvedMouseConfig,
  type ResolvedResumeConfig,
  type ResolvedSidebarBoardStatusItem,
  type ResolvedSidebarConfig,
  type ResolvedSidebarToolbarConfig,
  type ResolvedStatusBarConfig,
  type ResolvedTerminalConfig,
  type ShellProfile,
  type StatusBarContext,
  type StatusBarValue,
} from "@niwaterm/config";
import {
  defaultBoardConfig,
  defaultResumeConfig,
  defaultSidebarConfig,
  scaleLineHeight,
} from "@niwaterm/config";
import { AGENT_STATUS_TAB_VAR } from "../core/board";
import { applyAndBindStartupLayout } from "../core/board-startup";
import { decideResumeCommand, isBoardResumeEnabled } from "../core/resume-command";
import { isBuiltinLayoutName } from "../core/builtin-layouts";
import type { CopyModeInitialSelection } from "../core/copy-mode";
import { createBrowserBridge } from "../core/browser-bridge";
import { captureUrlScreenshot } from "./browser-screenshot";
import { createAppSession } from "./app-session";
import { HOST_PLATFORM } from "./host-platform";
import { popupCaptureFiles } from "./popup-capture-files";
import { readClipboardText, setClipboardWriteListener, writeClipboardText } from "./clipboard";
import {
  cleanupConfigImportDir,
  configDirPath,
  configFilePath,
  loadAndResolveConfig,
} from "./config";
import { decideConfigLoadOutcome } from "../core/config-resolve";
import type { ConfigDiagnostic } from "../core/config-diagnostics";
import { findConfigTypesBuildDir, syncConfigTypes } from "./config-module";
import { buildConfigSummary, type ConfigSummary } from "../core/config-summary";
import { watchConfigFile } from "./config-watcher";
import type { CustomViewCallResult, CustomViewHandlersHandle } from "../core/custom-view-handlers";
import { createDirExistenceCache, dirExistsSync } from "./dir-existence";
import type { MouseEventInput } from "../core/terminal-session";
import type { CommandTemplateAction, PreparedCommandTemplate } from "../core/command-template";
import { type CommandTemplatesHandle } from "../core/command-templates";
import { createFileRememberedValuesStore, rememberedValuesFilePath } from "./remembered-values";
import type { HoverButtonEntry, HoverButtonsHandle } from "../core/hover-buttons";
import { createIpcServer, ipcSocketPath, type IpcServer } from "./ipc-server";
import {
  type HoverButtonListEntry,
  type StatusBarRefreshResult,
  type StatusBarToggleResult,
} from "../core/ipc-handler";
import {
  applyBuiltinLayout,
  applyLayoutPreset,
  type ApplyLayoutResult,
} from "../core/layout-apply";
import { listResolvedLayouts, type LayoutListEntry } from "../core/layout-presets";
import { createLayoutSource, loadProjectPreset } from "./project-config";
import { DEFAULT_RESIZE_AMOUNT } from "../core/niwa-api";
import { isAllowedLinkUrl } from "../core/open-link";
import { resolveBoardNewTabCwd, resolveWorktreeInputPath } from "../core/board-worktree";
import {
  backupFilePathOf,
  loadPersistedState,
  persistedFilePath,
  savePersistedState,
  savePersistedStateSync,
} from "./persistence";
import { type PersistedState } from "../core/persistence";
import type { SelectionMenuEntry, SelectionMenuHandle } from "../core/selection-menu";
import { detectShellProfiles } from "./shell-profiles";
import { resolveShellProfileCommand } from "../core/shell-profiles";
import {
  createSidebarToolbar,
  type SidebarToolbarDefinition,
  type SidebarToolbarHandle,
} from "../core/sidebar-toolbar";
import {
  createStatusBar,
  type StatusBarDefinition,
  type StatusBarHandle,
} from "../core/status-bar";
import { createWslHomeResolver } from "./wsl-home";
import {
  listLeaves,
  type SplitOrientation,
  type SplitPlacement,
  type TabId,
  type TileId,
} from "../core/tile-layout";
import { enableWindowTransparency } from "./win-window";
import { sendWindowsNotification } from "./windows-notification";
import { createMacNotifier } from "./mac-notification";
import { createNotificationClickPoller } from "../core/notification-click-poller";
import {
  defaultWindowFrame,
  isFrameRestorable,
  loadWindowState,
  resolveWindowFrame,
  saveWindowState,
  type ScreenArea,
  type WindowFrame,
  windowStateFilePath,
} from "./window-state";
import { loadUiState, saveUiState, uiStateFilePath } from "./ui-state";
import { createWindowManager, type WindowId, type WindowOps } from "../core/window-manager";
import { buildWorktreeRemoveInvocation } from "../core/worktree-remove-command";
import type { AppRenderState, BoardId, WorkspaceId } from "../core/workspace-manager";

// macOSではメニューが無いとCmd+C/Cmd+V等のkey equivalentがWebViewに届かないため、標準メニューを設定する。
// これはmacOS固有の事情（key equivalentがメニュー経由で配送される）への対処なので他OSでは設定しない
if (process.platform === "darwin") {
  ApplicationMenu.setApplicationMenu([
    {
      label: "niwaterm",
      submenu: [
        { role: "hide", accelerator: "Command+H" },
        { role: "hideOthers" },
        { role: "showAll" },
        { type: "divider" },
        { role: "quit", accelerator: "Command+Q" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo", accelerator: "Command+Z" },
        { role: "redo", accelerator: "Command+Shift+Z" },
        { type: "divider" },
        { role: "cut", accelerator: "Command+X" },
        { role: "copy", accelerator: "Command+C" },
        { role: "paste", accelerator: "Command+V" },
        { role: "selectAll", accelerator: "Command+A" },
      ],
    },
  ]);
}

export type NiwaRPC = {
  bun: RPCSchema<{
    requests: {
      /**
       * サイドバーの起動時レイアウトメニューに並べるプリセット一覧。プロジェクトローカルの
       * プリセットは対象Boardのフォーカス中タブのcwdから解決するため、そのBoardのタブで
       * `niwa layout list`を叩いたのと同じ結果になる
       */
      listBoardLayouts: {
        params: { boardId: BoardId };
        response: { layouts: LayoutListEntry[] };
      };
      /**
       * 選択範囲を右クリックした時に出すユーザー定義項目（mouse.selectionMenu）。
       * 項目のrunはbun側に残るため、webviewへはidとラベルだけを返す
       */
      selectionMenuItems: {
        params: { tabId: TabId; text: string };
        response: { items: SelectionMenuEntry[] };
      };
      /**
       * ホバーボタン（hoverButtons）の枠を開いた時に並べる項目。項目のrunはbun側に残るため、
       * webviewへはidと表示内容だけを返す。ホバーのたびに問い合わせるのは、
       * 項目がタブの今の状況（AIエージェントの会話ログ等）から毎回組み立てられるため
       */
      hoverButtonItems: {
        params: { tabId: TabId; buttonId: string };
        response: { items: HoverButtonEntry[] };
      };
      /**
       * コマンドテンプレートの入力モーダルに出す内容。optionsの関数はbun側に残るため、
       * 開くたびに評価済みの選択肢を返す。tabIdはアクティブなタブで、無ければnull。
       * 未知のテンプレートならtemplateがnull
       */
      prepareCommandTemplate: {
        params: { templateId: string; tabId: TabId | null };
        response: { template: PreparedCommandTemplate | null };
      };
    };
    messages: {
      log: { msg: string };
      ready: {};
      input: { tabId: TabId; data: string };
      paste: { tabId: TabId; data: string };
      /** マウスレポート有効時（TUIアプリ等）にwebviewから転送されるマウス操作 */
      mouseEvent: { tabId: TabId; event: MouseEventInput };
      /**
       * vi風コピーモードへ入る（キーバインド・コマンドパレット・選択範囲の右クリックメニュー・
       * mouse.copyModeOnSelectから）。selectionはマウスで選んでいた範囲（画面座標）
       */
      enterCopyMode: { tabId: TabId; selection?: CopyModeInitialSelection };
      /** コピーモード中のキー入力。未割当キーはbun側で無視する */
      /** keysはキーをcanonicalizeParsed表記にした候補、textは検索文字列へ足す1文字（無ければnull） */
      copyModeKey: { tabId: TabId; keys: string[]; text: string | null };
      scroll: { tabId: TabId; deltaLines: number };
      scrollToTop: { tabId: TabId };
      scrollToBottom: { tabId: TabId };
      /** OSC 133のプロンプトマークを辿ってビューポートを前後のコマンドへ動かす */
      jumpPrompt: { tabId: TabId; direction: "up" | "down" };
      copySelection: { text: string };
      pasteFromClipboard: { tabId: TabId };
      /** ターミナル出力の中のリンク（OSC 8・link.rulesのどちらも）のクリック */
      openLink: { tabId: TabId; url: string; text: string };
      resize: {
        tabId: TabId;
        cols: number;
        rows: number;
        cellWidth: number;
        cellHeight: number;
      };
      splitTile: { tileId: TileId; orientation: SplitOrientation };
      newTab: { tileId: TileId; shellProfileId?: string; cwd?: string };
      newBrowserTab: { tileId: TileId; url?: string };
      /**
       * ブラウザタブの表示中URLが変わった（ページ内リンク・URL欄・戻る/進むのいずれも）。
       * Board切替でwebviewを作り直すときと永続化で、このURLが初期表示に使われる
       */
      browserUrlChanged: { tabId: TabId; url: string };
      /** viewId省略時は先頭のcustomView（`new-custom-view-tab`キーバインドからの経路がこれ） */
      newCustomViewTab: { tileId: TileId; viewId?: string };
      openPopup: {};
      closePopup: {};
      togglePopupVisibility: {};
      /** popup枠のドラッグ（移動・リサイズ）の確定値。単位はウィンドウに対するパーセント */
      setPopupGeometry: PopupGeometry;
      promotePopup: {};
      zoomFontSize: { delta: number };
      resetFontSizeZoom: {};
      switchTab: { tileId: TileId; tabId: TabId };
      moveTab: { fromTileId: TileId; tabId: TabId; toTileId: TileId };
      /** タブをタイルの端へドロップしての画面分割。targetTileIdを分割し、生まれた新タイルへタブを移す */
      moveTabToSplit: {
        fromTileId: TileId;
        tabId: TabId;
        targetTileId: TileId;
        orientation: SplitOrientation;
        placement: SplitPlacement;
      };
      closeTab: { tileId: TileId; tabId: TabId };
      /** mainview側のConfirmDialogで確認済みのタブ再起動要求（niwa.tab.respawnと同機構、常にデフォルトシェル・元cwd引き継ぎ） */
      restartTab: { tabId: TabId };
      focusTile: { tileId: TileId };
      focusDirection: { direction: "up" | "down" | "left" | "right" };
      toggleZoomTile: { tileId: TileId };
      setTabAutoZoom: { tabId: TabId; enabled: boolean };
      resizeTileInDirection: { direction: "up" | "down" | "left" | "right" };
      resizeSplit: { splitId: TileId; ratio: number };
      newWorkspace: {};
      /** 一時ウィンドウ（前回の状態を復元せず、閉じても何も残さないOSウィンドウ）を開く */
      newWindow: {};
      /** close-windowアクションからの、このwebviewが載っているOSウィンドウを閉じる要求 */
      closeWindow: {};
      /** quit-appアクションからの、mainview側のConfirmDialogで確認済みのniwaterm終了要求 */
      quitApp: {};
      switchWorkspace: { workspaceId: WorkspaceId };
      /** サイドバーのD&D・move-workspace-*キーバインドからの並び替え。toIndexは0始まり（範囲外はbun側でクランプ） */
      moveWorkspace: { workspaceId: WorkspaceId; toIndex: number };
      closeWorkspace: { workspaceId: WorkspaceId };
      newBoard: { workspaceId: WorkspaceId; cwd?: string };
      switchBoard: { boardId: BoardId };
      /** サイドバーのD&D・move-board-*キーバインドからの並び替え。toIndexは所属ワークスペース内の0始まりの位置（範囲外はbun側でクランプ） */
      moveBoard: { boardId: BoardId; toIndex: number };
      /**
       * サイドバーの別ワークスペースへのD&D・move-board-to-workspaceのピッカーからの移動。
       * toIndexは移動先ワークスペース内の0始まりの挿入位置で、省略時は末尾。
       * 移動元が空になる（＝そのワークスペースが畳まれる）場合の確認はwebview側が取ってから送る
       */
      moveBoardToWorkspace: { boardId: BoardId; workspaceId: WorkspaceId; toIndex?: number };
      closeBoard: { boardId: BoardId };
      renameTab: { tabId: TabId; name: string };
      renameTile: { tileId: TileId; name: string };
      renameWorkspace: { workspaceId: WorkspaceId; name: string };
      renameBoard: { boardId: BoardId; name: string };
      /**
       * set-board-worktreeアクション・サイドバーの右クリックからのワークツリー紐づけの張り替え。
       * pathは入力欄の生の値（相対パス可。空文字列とnullは紐づけ解除）で、絶対パスへの解決はbun側で行う
       */
      setBoardWorktreePath: { boardId: BoardId; path: string | null };
      /**
       * サイドバーの右クリックからの、Boardに紐づくワークツリーの削除。webview側で確認を取ってから送る。
       * 結果を読めるよう、`niwa worktree remove`を終了後も閉じないポップアップで実行する
       */
      removeBoardWorktree: { boardId: BoardId; deleteBranch: boolean; force: boolean };
      /**
       * サイドバーの右クリック・set-board-phase:<id>アクションからの作業フェーズの切り替え。
       * phaseはboard.phasesのidか任意の文字列で、nullは解除
       */
      setBoardPhase: { boardId: BoardId; phase: string | null };
      /** サイドバーの右クリックからの、実行中だったコマンドの打ち直しの切り替え。nullは設定に従う */
      setBoardResume: { boardId: BoardId; resume: boolean | null };
      /**
       * サイドバーの右クリックからのレイアウト適用。選んだプリセットをそのBoardへ今すぐ適用し、
       * 起動時レイアウトとしても紐づける（CLIの`layout apply --replace --startup`と同じ）。
       * 既存タブを閉じる確認と、プロジェクトローカル由来の場合のtrust確認はwebview側で取ってから送る
       */
      applyBoardLayout: { boardId: BoardId; preset: string; trust?: boolean };
      /** サイドバーの右クリックからの起動時レイアウトの紐づけ解除（CLIの`board startup clear`と同じ） */
      clearBoardStartup: { boardId: BoardId };
      /** keybindingsのBindingTargetがkind:"custom"の場合に発火する。handlerIdはniwa-api.tsのhandlerRegistryのキー */
      runKeybindHandler: { handlerId: string };
      /** 右クリックメニューで選ばれたユーザー定義項目。idはselectionMenuItemsで返したもの */
      runSelectionMenuItem: { id: string };
      /** ホバーボタンで押された項目。idはhoverButtonItemsで返したもの */
      runHoverButtonItem: { tabId: TabId; buttonId: string; id: string };
      /**
       * コマンドテンプレートの入力モーダルで送られた値。pasteはEnterを押さずにtabIdのタブへ入力し、
       * runは入力してEnterまで送る。copyはクリップボードへ入れるだけ。
       * 空の欄が無いかはwebview側で止めているが、bun側でも組み立て時に確かめる
       */
      submitCommandTemplate: {
        templateId: string;
        tabId: TabId | null;
        values: Record<string, string>;
        action: CommandTemplateAction;
      };
      /** ステータスバーで押された部品。idはconfigのstatusBarで配ったもの */
      runStatusBarItem: { id: string };
      /** サイドバーのツールバーで押された部品のうちrunを持つもの。idはconfigのsidebarToolbarで配ったもの */
      runSidebarToolbarItem: { id: string };
      /** toggle-status-barキーバインド・コマンドパレット。表示状態は全ウィンドウ共通でbun側が持つ */
      toggleStatusBar: {};
      /** refresh-status-barキーバインド・コマンドパレット */
      refreshStatusBar: {};
      /**
       * customViewのHTMLがniwaterm.callで呼んだユーザー定義ハンドラ（customViews[].handlers）。
       * 関数の実体はbun側にあるため、webviewはビューのidと名前・payloadだけを送ってくる
       * （ハンドラ名はビューごとに独立しているため、名前だけでは実体を引けない）。
       * requestではなくmessageなのは、ハンドラがgit操作・依存インストール等でいくらでも長くなりうるためで、
       * 結果はcustomViewCallResultで返す（RPCのmaxRequestTimeで打ち切られると、
       * 実際には完了した操作がHTML側でエラー表示される）
       */
      customViewCall: { callId: string; viewId: string; name: string; payload: unknown };
      /** reload-configキーバインド・コマンドパレットからの手動リロード要求。ファイル監視での自動リロードと同じhandleConfigFileChangedを呼ぶ */
      reloadConfig: {};
      /** そのウィンドウのフォーカス状態。ベルの通知要否・既読判定に使う */
      windowFocusChanged: { focused: boolean };
    };
  }>;
  webview: RPCSchema<{
    requests: {
      /** ブラウザタブのURLを遷移する。次のdom-ready（またはmainview側の内部タイムアウト）まで待って解決する */
      browserNavigate: {
        params: { tabId: TabId; url: string };
        response: { ok: true } | { ok: false; error: string };
      };
      /**
       * ブラウザタブ（OOPIF）内でJSを実行し、host-message経由の結果を待って返す汎用プリミティブ。
       * MVPではgetText/getHTML用の固定コードのみbun側から渡す想定
       * （CLIから任意JSを直接指定できるようにはしない。click/fill実装時にセキュリティ境界を再検討する）
       */
      execBrowserJs: {
        params: { tabId: TabId; code: string };
        response: { ok: true; result: unknown } | { ok: false; error: string };
      };
    };
    messages: {
      render: AppRenderState;
      config: {
        keybindings: KeybindingsConfig;
        appearance: ResolvedAppearanceConfig;
        mouse: ResolvedMouseConfig;
        /** ターミナル出力の中のURL判定ルールと、開くのに押しておく修飾キー（openはbun側で使う） */
        link: ResolvedLinkConfig;
        customViews: ResolvedCustomViewConfig[];
        /** タブの端に出るホバーボタンの定義。どのタブへ帯を張るかはhoverButtonTabsで別に配る */
        hoverButtons: ResolvedHoverButtonConfig[];
        /** コマンドパレットに並べるコマンドテンプレート。選択肢はprepareCommandTemplateで開くたびに取る */
        commandTemplates: ResolvedCommandTemplateConfig[];
        /** ウィンドウ下端のステータスバーの部品の並び。値はstatusBarValuesで別に配る */
        statusBar: ResolvedStatusBarConfig;
        /** サイドバー上端のツールバーの部品の並び。値はsidebarToolbarValuesで別に配る */
        sidebarToolbar: ResolvedSidebarToolbarConfig;
        shellProfiles: ShellProfile[];
        /** Boardへ付けられるフェーズの候補（board.phases）。サイドバーのメニュー・コマンドパレットに並ぶ */
        boardPhases: ResolvedBoardPhase[];
        /** サイドバーのBoard行のステータスラインに並べる項目（sidebar.boardStatus）。設定した順 */
        boardStatus: ResolvedSidebarBoardStatusItem[];
        /** 設定モーダル（show-config）に出す現在の設定値。CLIの`niwa config show`と同じ内容 */
        configSummary: ConfigSummary;
      };
      /**
       * ホバーボタンの帯を張るタブ。tabId → 有効なボタンidで、1つも無いタブは含まれない。
       * showの評価はタブの状況が変わった時だけ走るため、内容が前回と変わったときにしか送らない
       */
      hoverButtonTabs: { byTabId: Record<TabId, string[]> };
      /**
       * ステータスバーの部品の評価済みの値（部品id → 値）。builtin:modeはwebview側で描くので含まない。
       * 状況が変わった時・intervalの周期で評価し直し、内容が前回と変わったときにしか送らない
       */
      statusBarValues: { values: Record<string, StatusBarValue> };
      /** サイドバーのツールバーの、source・renderを持つ部品の評価済みの値（statusBarValuesと同じ扱い） */
      sidebarToolbarValues: { values: Record<string, StatusBarValue> };
      /**
       * ユーザーがステータスバーを隠したか（toggle-status-bar・CLIの`status-bar toggle`）。
       * 設定のstatusBar.visibleとは別に持ち、両方が出す指定の時だけ出す
       */
      statusBarHidden: { hidden: boolean };
      /**
       * ホバーボタンを強制的に出したままにする（CLIの`tab hover reveal`）。positionがnullなら解除。
       * 出ている間はマウスの出入りでは引っ込まない
       */
      revealHoverButton: { tabId: TabId; position: HoverButtonPosition | null };
      copied: { chars: number; lines: number };
      /** niwa.commandTemplate.open(id)（キーバインド・ホバーボタン）からの、入力モーダルを開く要求 */
      openCommandTemplate: { templateId: string };
      /**
       * サイドバーに出すビューの指定（CLIの`niwa sidebar switch`から）。viewIdは
       * customViewのidかワークスペース一覧のid。存在確認はIPCサーバー側で済んでいる
       */
      setSidebarView: { viewId: string };
      /** customViewCallの結果。callIdは呼び出し元のwebviewが発行したもの */
      customViewCallResult: CustomViewCallResult & { callId: string };
    };
  }>;
};

/**
 * OSウィンドウ1枚ぶんの、描画側（Electrobun側）の状態。中身（Workspace以下）は
 * window-manager.tsが持ち、ここが持つのはBrowserWindow・rpcと描画のコアレス状態だけ
 */
interface WindowView {
  windowId: WindowId;
  browserWindow: InstanceType<typeof BrowserWindow>;
  /** OSのフォーカスがこのウィンドウにあるか（webview側のfocus/blurから届く）。ベルの扱いを分けるのに使う */
  focused: boolean;
  /** webviewの中身へOSキーボードフォーカスを渡し済みか（readyは再送されうるので1回だけ渡す） */
  webviewFocused: boolean;
  renderScheduled: boolean;
  /** 前回webviewへ送ったパレットCSS（dropUnchangedPaletteCss参照） */
  lastPaletteCssByTabId: Map<TabId, string>;
  /** 前回の描画でwebviewへ画素を渡したKitty graphicsの画像（dropSentKittyImages参照） */
  sentKittyImageKeys: Set<string>;
  /** 前回webviewへ送ったホバーボタンの帯の割り当て（sendHoverButtonTabs参照）。未送信は空文字列 */
  lastHoverButtonTabs: string;
  /** 保存対象のウィンドウ枠。一時ウィンドウでは保存しないので参照されない */
  frame: WindowFrame;
  frameSaveScheduled: boolean;
  /** 後始末が済んでいるか。OSのクローズとwindow-manager側の終了の両方から閉じられるため持つ */
  closed: boolean;
  /** webviewからreadyが届いたか。届くまではrpcSendOfが送り先を返さない（理由はrpcSendOf参照） */
  ready: boolean;
}

const views = new Map<WindowId, WindowView>();

/**
 * そのウィンドウのwebviewへメッセージを送る口。ウィンドウ生成直後はまだrpcが立っておらず、
 * PTYの初回出力等からの描画要求が先に来ることがあるため、都度引き直してnullチェックする。
 *
 * webviewのreadyが届くまでも送らない。Electroviewはスクリプト読み込み前に届いたメッセージを
 * 溜めておき、コンストラクタ内で同期的に処理する。mainview/index.tsはモジュールの途中で
 * Electroviewを作るため、そこで処理されたrenderは後ろで宣言されたconst（hoverButtons等）に
 * 触れてReferenceErrorで途中終了し、タブのResizeObserverが付かないままPTYが2x2で起動する。
 * readyのハンドラがrender・config等を一式送り直すので、それまでの分は捨ててよい
 * （詳細: docs/known-issues/electroview-processes-early-messages-during-module-init.md）
 */
function rpcSendOf(windowId: WindowId): any {
  const view = views.get(windowId);
  if (!view || view.closed || !view.ready) return null;
  return (view.browserWindow.webview.rpc as any)?.send ?? null;
}

// 描画は16msでコアレス（連続出力時のRPC洪水を防ぐ）
function scheduleRender(windowId: WindowId) {
  const view = views.get(windowId);
  if (!view || view.renderScheduled) return;
  view.renderScheduled = true;
  setTimeout(() => {
    view.renderScheduled = false;
    render(windowId);
  }, 16);
}

/** 全ウィンドウを描き直す（設定変更・フォントサイズ変更など、どのウィンドウにも効く変化） */
function scheduleRenderAll() {
  for (const windowId of views.keys()) scheduleRender(windowId);
}

function render(windowId: WindowId) {
  const view = views.get(windowId);
  const rpcSend = rpcSendOf(windowId);
  if (!view || !rpcSend) return;
  // 画面に出ているタブのベルは既読として消す。描画のたびに拾うことで、タブ切替・Board切替・
  // ワークスペース切替・ウィンドウのフォーカス復帰のどの経路でも取りこぼさない
  if (view.focused) windowManager.clearBellOnVisibleTabs(windowId);
  const snap = windowManager.snapshotOf(windowId);
  if (!snap) return;
  dropUnchangedPaletteCss(view, snap);
  dropSentKittyImages(view, snap);
  sendHoverButtonTabs(view, snap);
  const statusBarCtx = statusBarContextOf(windowId, snap);
  statusBarHandle?.update(windowId, statusBarCtx);
  sidebarToolbarHandle?.update(windowId, statusBarCtx);
  view.browserWindow.setTitle(
    snap.workspaceIds.length === 1
      ? APP_VARIANT
      : `${APP_VARIANT} — Workspace ${snap.workspaceIds.indexOf(snap.activeWorkspaceId) + 1}/${snap.workspaceIds.length}`,
  );
  rpcSend.render(snap);
}

/**
 * 前回webviewへ送ったのと同じパレットCSSをnullへ潰す。パレットは6KB強ある一方、
 * OSC 4等で塗り替えられない限り変わらないため、毎フレーム運ぶとRPCのペイロードが
 * 無駄に膨らむ。webviewは受け取ったパレットを保持して次回以降も使い回す（mainview側の
 * applyPaletteCss）ので、送り直しは内容が変わったときだけでよい。
 * 保持はウィンドウごと（webviewごと）に分ける
 */
function dropUnchangedPaletteCss(view: WindowView, snap: AppRenderState): void {
  const board = snap.workspace.board;
  if (!board) return;
  // popupのPTY描画状態もboard.tabsに同居しているため、ここを見るだけで両方拾える
  for (const [tabId, state] of Object.entries(board.tabs)) {
    if (state.kind !== "terminal" || state.paletteCss === null) continue;
    if (view.lastPaletteCssByTabId.get(tabId) === state.paletteCss) state.paletteCss = null;
    else view.lastPaletteCssByTabId.set(tabId, state.paletteCss);
  }
}

/**
 * 前回の描画でwebviewへ渡し済みのKitty graphicsの画像は画素（base64）を省く。画像は数MBに
 * なりうるため、表示し続けている間に毎フレーム運ぶわけにはいかない。
 * webview側（mainview/kitty-images.ts）は「今回の描画で参照された画像」だけをキャッシュに残すので、
 * こちらも送信済みの記録を同じ範囲へ絞る。画面から一度消えた画像は、再び映ったときに送り直す
 */
function dropSentKittyImages(view: WindowView, snap: AppRenderState): void {
  const sent = new Set<string>();
  for (const state of Object.values(snap.workspace.board?.tabs ?? {})) {
    if (state.kind !== "terminal" || state.kittyImages.length === 0) continue;
    state.kittyImages = state.kittyImages.map((image) => {
      const alreadySent = view.sentKittyImageKeys.has(image.key) || sent.has(image.key);
      sent.add(image.key);
      // 画像オブジェクトはghostty.ts側のキャッシュと共有しているため書き換えずに作り直す
      return alreadySent ? { ...image, rgbaBase64: null } : image;
    });
  }
  view.sentKittyImageKeys = sent;
}

/**
 * ホバーボタンの帯を張るタブをwebviewへ配る。帯はターミナルのクリック・選択・マウスレポートを
 * 奪うため、ユーザーのshowがtrueを返したタブにだけ張る。showの評価は描画のたびに全タブぶん
 * 問われることになるので、hoverButtonsHandle側でタブの状況が変わった時だけ呼び直させ、
 * ここでは結果が前回と変わったときだけ送る。
 * ブラウザタブ・customViewタブを外すのは、OOPIFがHTMLより手前に描かれて重ねても見えず、
 * マウスイベントも奪われてホバーを拾えないため
 * （docs/known-issues/electrobun-hidden-webview-still-eats-mouse-events.md）
 */
function sendHoverButtonTabs(view: WindowView, snap: AppRenderState): void {
  const board = snap.workspace.boards.find((entry) => entry.active);
  const tabs = snap.workspace.board?.tabs ?? {};
  const contexts: HoverButtonContext[] = [];
  for (const [tabId, vars] of Object.entries(board?.tabVars ?? {})) {
    if (tabs[tabId]?.kind !== "terminal") continue;
    contexts.push({ tabId, cwd: vars["cwd"], vars, tabName: board?.tabNames[tabId] });
  }
  const byTabId = hoverButtonsHandle.activeIdsByTab(contexts);
  const serialized = JSON.stringify(byTabId);
  if (view.lastHoverButtonTabs === serialized) return;
  view.lastHoverButtonTabs = serialized;
  rpcSendOf(view.windowId)?.hoverButtonTabs({ byTabId });
}

/**
 * ステータスバーのrender・runへ渡す状況。基準はそのウィンドウでフォーカス中のタイルのアクティブタブ。
 * ワークスペース名・Board名の連番へのフォールバックはサイドバー（sidebar-props.tsの
 * workspaceLabel・boardLabel）と揃える
 */
function statusBarContextOf(windowId: WindowId, snap: AppRenderState): StatusBarContext {
  const workspaceIndex = snap.workspaces.findIndex(
    (entry) => entry.workspaceId === snap.activeWorkspaceId,
  );
  const workspace = snap.workspaces[workspaceIndex];
  const boardIndex = workspace?.boards.findIndex((entry) => entry.active) ?? -1;
  const board = boardIndex >= 0 ? workspace?.boards[boardIndex] : undefined;
  const leaf = board
    ? listLeaves(board.layout).find((entry) => entry.id === board.focusedTileId)
    : undefined;
  const tabId = leaf?.activeTabId ?? null;
  const vars = (tabId !== null ? board?.tabVars[tabId] : undefined) ?? {};
  return {
    windowId,
    workspaceId: snap.activeWorkspaceId,
    workspaceName: workspace?.name || `Workspace ${workspaceIndex + 1}`,
    boardId: board?.boardId ?? null,
    boardName: board ? board.name || board.autoName || `Board ${boardIndex + 1}` : null,
    tabId,
    cwd: vars["cwd"],
    vars,
    tabName: tabId !== null ? board?.tabNames[tabId] : undefined,
  };
}

/**
 * ホバーボタンのshow・itemsへ渡すタブの状況を組み立てる。cwdはOSC7報告をそのまま
 * タブ変数の"cwd"へ入れているので、varsから引けばよい（selectionMenuと同じ引き方）
 */
function hoverButtonContextOf(tabId: TabId): HoverButtonContext {
  const vars = windowManager.listTabVars(tabId) ?? {};
  return {
    tabId,
    cwd: vars["cwd"],
    vars,
    tabName: windowManager.getTabName(tabId) ?? undefined,
  };
}

function commandTemplateContextOf(tabId: TabId | null): CommandTemplateContext {
  if (tabId === null) return { tabId: undefined, cwd: undefined, vars: {} };
  const vars = windowManager.listTabVars(tabId) ?? {};
  return { tabId, cwd: vars["cwd"], vars };
}

/**
 * 入力モーダルで送られた値でコマンドを組み立てて送る。手で貼り付けたときと同じ経路で入れるため、
 * シェルがブラケットペーストを有効にしていればその囲みも付く。runのEnterは囲みの外から別に送るので、
 * 貼った行がそのまま実行される
 */
function submitCommandTemplate(
  windowId: WindowId,
  templateId: string,
  tabId: TabId | null,
  values: Record<string, string>,
  action: CommandTemplateAction,
): void {
  const result = commandTemplates.submit(templateId, values);
  if (!result.ok) {
    console.log(`[bun] command template ${templateId}: ${result.error}`);
    return;
  }
  if (action === "copy") {
    writeClipboardText(result.text);
    rpcSendOf(windowId)?.copied({ chars: result.text.length, lines: 1 });
    return;
  }
  if (tabId === null) return;
  windowManager.handlePaste(tabId, result.text);
  if (action === "run") windowManager.handleInput(tabId, "\r");
}

/** 設定はアプリ全体で共通なので、windowId省略時は全ウィンドウへ送る */
function sendConfig(windowId?: WindowId) {
  const targets = windowId !== undefined ? [windowId] : [...views.keys()];
  for (const id of targets) {
    const rpcSend = rpcSendOf(id);
    if (!rpcSend) continue;
    rpcSend.config({
      keybindings,
      appearance: effectiveAppearance(),
      mouse,
      link: linkConfig,
      customViews,
      hoverButtons,
      commandTemplates: commandTemplates.resolved(),
      statusBar: statusBarHandle?.resolved() ?? HIDDEN_STATUS_BAR,
      sidebarToolbar: sidebarToolbarHandle?.resolved() ?? HIDDEN_SIDEBAR_TOOLBAR,
      shellProfiles,
      boardPhases: boardConfig.phases,
      boardStatus: sidebarConfig.boardStatus,
      configSummary: currentConfigSummary(),
    });
  }
}

/**
 * customViewのniwaterm.callの結果を返す。callIdはwebview側がウィンドウごとに重複しない形で
 * 発行するため、どのウィンドウのcustomViewからの呼び出しかを保持せず全ウィンドウへ送ってよい
 * （自分が出したcallIdでなければwebview側が無視する）
 */
function sendCustomViewCallResult(callId: string, result: CustomViewCallResult): void {
  for (const id of views.keys()) {
    rpcSendOf(id)?.customViewCallResult({ callId, ...result });
  }
}

/**
 * viewId指定があればそのidのcustomView、省略時は先頭のもの。該当が無ければnull
 * （`new-custom-view-tab`キーバインドはビューを指定しないため先頭へ落ちる）
 */
function findCustomView(viewId?: string): ResolvedCustomViewConfig | null {
  if (viewId === undefined) return customViews[0] ?? null;
  return customViews.find((view) => view.id === viewId) ?? null;
}

/**
 * サイドバーに出すビューを切り替える（CLIの`niwa sidebar switch`から）。サイドバーの表示状態は
 * ウィンドウごとにwebview側が持つため、呼び出し元タブのウィンドウ（不明ならフォーカス中）へ送る
 */
function sendSidebarView(viewId: string, windowId: WindowId | null): void {
  rpcSendOf(windowId ?? windowManager.getFocusedWindowId())?.setSidebarView({ viewId });
}

const STATUS_BAR_DISABLED_ERROR = "statusBar is disabled in config (statusBar: false)";

/**
 * ステータスバーを隠す／出す（toggle-status-barキーバインド・CLIの`status-bar toggle`）。
 * visible省略で今の逆へ。全ウィンドウへ同時に反映し、次回起動時にも引き継ぐ
 */
function toggleStatusBar(visible?: boolean): StatusBarToggleResult {
  if (!statusBarHandle?.resolved().visible) return { ok: false, error: STATUS_BAR_DISABLED_ERROR };
  const hidden = visible === undefined ? !uiState.statusBarHidden : !visible;
  if (uiState.statusBarHidden !== hidden) {
    uiState = { ...uiState, statusBarHidden: hidden };
    try {
      saveUiState(uiStatePath, uiState);
    } catch (err) {
      console.log(`[bun] failed to save ui state: ${String(err)}`);
    }
  }
  statusBarHandle.setHidden(hidden);
  for (const windowId of views.keys()) rpcSendOf(windowId)?.statusBarHidden({ hidden });
  return { ok: true, visible: !hidden };
}

/**
 * ステータスバーの部品を全ウィンドウで評価し直す（refresh-status-barキーバインド・CLIの
 * `status-bar refresh`）。itemId省略で全部品
 */
function refreshStatusBar(itemId?: string): StatusBarRefreshResult {
  if (!statusBarHandle?.resolved().visible) return { ok: false, error: STATUS_BAR_DISABLED_ERROR };
  if (statusBarHandle.refresh(itemId)) return { ok: true };
  const { sections } = statusBarHandle.resolved();
  const ids = [...sections.left, ...sections.center, ...sections.right].map((item) => item.id);
  return {
    ok: false,
    error: `status bar item not found: ${itemId} (available: ${ids.join(", ")})`,
  };
}

/**
 * そのタブで今出せるホバーボタンと、並ぶ項目を返す（CLIの`niwa tab hover list`から）。
 * 項目の組み立てはホバー時と同じ経路を通すので、CLIで見えるものと画面に出るものが一致する
 */
async function listHoverButtons(tabId: TabId): Promise<HoverButtonListEntry[]> {
  const ctx = hoverButtonContextOf(tabId);
  const activeIds = new Set(hoverButtonsHandle.activeIdsByTab([ctx])[tabId] ?? []);
  const entries: HoverButtonListEntry[] = [];
  for (const button of hoverButtons) {
    if (!activeIds.has(button.id)) continue;
    entries.push({
      id: button.id,
      position: button.position,
      items: await hoverButtonsHandle.build(ctx, button.id),
    });
  }
  return entries;
}

/**
 * ホバーボタンを強制的に出す／しまう（CLIの`niwa tab hover reveal`・`hide`から）。
 * ホバーは合成入力では当てにくく、実機での目視・スクリーンショット確認の足場が要るため
 */
function revealHoverButton(tabId: TabId, position: HoverButtonPosition | null): void {
  const windowId = windowManager.windowIdOfTab(tabId) ?? windowManager.getFocusedWindowId();
  rpcSendOf(windowId)?.revealHoverButton({ tabId, position });
}

/**
 * クリップボードへ入った直後にwebviewへ知らせる（コピー完了バッジ用）。マウス選択・キーバインド・
 * コピーモードのどの経路でも同じ表示にするため、clipboard.tsの書き込み口から一括で拾う。
 * 表示先タブはwebview側が決めるためここでは送らない
 */
function sendCopied(text: string): void {
  // コピーは操作しているウィンドウで起きるため、バッジもフォーカス中ウィンドウにだけ出す
  const rpcSend = rpcSendOf(windowManager.getFocusedWindowId());
  if (!rpcSend) return;
  // 末尾の改行は数えない（行末まで選択したときに1行多く見える・空コピーで0文字と出るのを防ぐ）
  const body = text.replace(/\n+$/u, "");
  if (body === "") return;
  rpcSend.copied({ chars: [...body].length, lines: body.split("\n").length });
}
setClipboardWriteListener(sendCopied);

// キーバインド・CLI・コマンドパレットからの実行時フォントサイズ変更（configファイルの
// appearance.fontSizeとは独立したズーム量として保持する）。設定ファイルのホットリロードでは
// リセットしない: ユーザーの直近の調整はconfig編集後も維持されるべきという判断
const MIN_FONT_SIZE = 6;
const MAX_FONT_SIZE = 48;
const FONT_SIZE_STEP = 1;
let fontSizeZoomDelta = 0;

function clampFontSize(size: number): number {
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, size));
}

function effectiveAppearance(): ResolvedAppearanceConfig {
  if (fontSizeZoomDelta === 0) return appearance;
  const fontSize = clampFontSize(appearance.fontSize + fontSizeZoomDelta);
  return { ...appearance, fontSize, lineHeight: scaleLineHeight(appearance, fontSize) };
}

function adjustFontSize(delta: number): number {
  const clamped = clampFontSize(appearance.fontSize + fontSizeZoomDelta + delta);
  fontSizeZoomDelta = clamped - appearance.fontSize;
  sendConfig();
  return clamped;
}

function resetFontSizeZoom(): number {
  fontSizeZoomDelta = 0;
  sendConfig();
  return appearance.fontSize;
}

/**
 * ウィンドウ枠の保存先。前回のサイズ・位置を復元するのはメインウィンドウだけで、
 * 一時ウィンドウは既定の枠を少しずつずらして重ねる（ブラウザの新規ウィンドウと同じ扱い）
 */
const windowFramePath = windowStateFilePath();

/**
 * 起動時に前回の状態を読めなかった理由。nullなら保存してよい。
 * 読めなかっただけのworkspaces.jsonを真っ白な状態で上書きすると復旧不能になるため、
 * 読めなかった起動ではそのまま保存を止める（次の起動でファイルを直せば復元できる）
 */
let persistBlockedReason: string | null = null;

/**
 * workspaces.jsonへ書き出す内容。書き出すのはメインウィンドウの中身だけで、
 * 起動時に前回の状態を読めなかった場合と、
 * メインウィンドウが閉じた後（一時ウィンドウだけが残っている状態）はnullを返す。
 * 一時ウィンドウの中身で前回の状態を上書きしないため
 */
function persistableState(): PersistedState | null {
  if (persistBlockedReason !== null) return null;
  return windowManager.persistentState();
}

// 書き込みの直列化に使う。キューで待っている間に新しい保存が積まれた古い内容は捨てる
// （同じパスへの書き込みが重なると、内容が混ざった中途半端なファイルが残るため）
let persistQueue: Promise<void> = Promise.resolve();
let persistSeq = 0;

/** workspaces.jsonへ今すぐ書き出す（非同期）。直前の書き込みが終わるまで待ってから書く */
function savePersistedStateNow(): void {
  const state = persistableState();
  if (state === null) return;
  const seq = ++persistSeq;
  persistQueue = persistQueue
    .then(async () => {
      if (seq !== persistSeq) return;
      await savePersistedState(persistedFilePath(), state);
    })
    .catch((err: unknown) => {
      console.log(`[bun] failed to save persisted state: ${String(err)}`);
    });
}

// レイアウト骨格の永続化は500msでコアレス（連続ドラッグ等での書き込み過多を防ぐ）
let persistTimer: ReturnType<typeof setTimeout> | null = null;
function schedulePersist() {
  if (persistTimer !== null) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    savePersistedStateNow();
  }, 500);
}

/**
 * アプリ・メインウィンドウが閉じる直前の書き出し。非同期の書き込みはプロセスの終了に
 * 間に合わないため同期で書く。persistSeqを進めるのは、キューで待っている古い内容の
 * 書き込みがこの後に実行されて新しい内容を巻き戻さないようにするため
 */
function savePersistedStateOnExit(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  const state = persistableState();
  if (state === null) return;
  persistSeq++;
  try {
    savePersistedStateSync(persistedFilePath(), state);
  } catch (err) {
    console.log(`[bun] failed to save persisted state on exit: ${String(err)}`);
  }
}

function onDirty(windowId: WindowId) {
  scheduleRender(windowId);
  // 一時ウィンドウの変化は保存しない（閉じた後に何も残さないのが一時ウィンドウの約束）
  if (windowManager.isPersistent(windowId)) schedulePersist();
}

let ipcServer: IpcServer | null = null;

/** 最後のウィンドウが閉じてからプロセスを落とすまでの猶予(ms)。CLIへレスポンスを返し切るため */
const EXIT_GRACE_MS = 100;

let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  configWatcher.close();
  worktreeExistence.dispose();
  windowManager.dispose();
  ipcServer?.close();
  cleanupConfigImportDir();
}

/**
 * quit-appアクションからのniwaterm自体の終了。Electrobunはprocess.exitを上書きしており、
 * before-quitイベント（ウィンドウ枠・レイアウト骨格の保存＋cleanup）を経てネイティブ側の
 * 終了シーケンスへ入るため、Cmd+Qやメニューからの終了と同じ道筋になる。
 * ハンドラの中から同期的に落とすと呼び出し元へ応答を返す前にプロセスが消えるため、
 * 返し終える余地を残してから落とす
 */
function quitApp(): void {
  setTimeout(() => {
    process.exit(0);
  }, EXIT_GRACE_MS);
}

let userConfigLoaded: boolean;
/** 直近の読み込み試行が失敗した理由。成功・ファイル不在ならnull */
let configLoadError: string | null = null;
/** 今効いている設定を解決したときに出た警告。読み込みに失敗した回のぶんでは上書きしない */
let configDiagnostics: ConfigDiagnostic[] = [];
let keybindings: KeybindingsConfig;
// コピーモード中の打鍵ごとにコンパイルし直さないよう、keybindingsが差し替わったときだけ作り直す
let copyModeKeymapCache: { source: KeybindingsConfig; keymap: CompiledCopyModeKeymap } | null =
  null;
// 起動時のrefreshConfig()は未適用なら必ず適用するので、トップレベルで読む時点では代入済み
let appearance!: ResolvedAppearanceConfig;
let browser: ResolvedBrowserConfig;
// 復元したBoardの自動名は設定の読み込みより前に決まる（windowManagerの生成時）ため、
// 未読込の間も方式を引けるよう既定値で初期化しておく
let boardConfig: ResolvedBoardConfig = defaultBoardConfig;
let resumeConfig: ResolvedResumeConfig = defaultResumeConfig;
let sidebarConfig: ResolvedSidebarConfig = defaultSidebarConfig;
let terminalConfig: ResolvedTerminalConfig;
let customViews: ResolvedCustomViewConfig[];
let customViewHandlers: CustomViewHandlersHandle;
let hoverButtons: ResolvedHoverButtonConfig[];
let hoverButtonsHandle: HoverButtonsHandle;
let commandTemplates: CommandTemplatesHandle;
/** rememberLastValuesの値。設定のホットリロードをまたいで覚えておくため、ここで1つだけ作る */
const rememberedCommandTemplateValues = createFileRememberedValuesStore(rememberedValuesFilePath());
/** 設定の初回読み込み前はnull。読み込み前にwebviewへ設定を送ることは無いが、描画は先に走りうる */
let statusBarHandle: StatusBarHandle | null = null;
/** config showで部品のidを引けるよう、関数を含む解決結果をそのまま持つ */
let statusBarDefinition: StatusBarDefinition = { visible: false, css: "", components: [] };
/** 設定の初回読み込み前はnull */
let sidebarToolbarHandle: SidebarToolbarHandle | null = null;
let sidebarToolbarDefinition: SidebarToolbarDefinition = {
  visible: false,
  css: "",
  components: [],
};
/** builtin:cwdを縮めるため。設定のリロードをまたいで問い合わせ結果を使い回す */
const wslHomes = createWslHomeResolver({
  onResolved: () => {
    statusBarHandle?.refresh();
    sidebarToolbarHandle?.refresh();
  },
});
const HIDDEN_STATUS_BAR: ResolvedStatusBarConfig = {
  visible: false,
  css: "",
  sections: { left: [], center: [], right: [] },
};
const HIDDEN_SIDEBAR_TOOLBAR: ResolvedSidebarToolbarConfig = {
  visible: false,
  css: "",
  sections: { left: [], right: [] },
};
const uiStatePath = uiStateFilePath();
/** キーバインド・CLIで切り替えた表示状態。全ウィンドウで共有し、次回起動時に引き継ぐ */
let uiState = loadUiState(uiStatePath);
let defaultShell: string | undefined;
let shellProfiles: ShellProfile[];
let layouts: LayoutsConfig;
let mouse: ResolvedMouseConfig;
let selectionMenu: SelectionMenuHandle;
let workspaceDefaultCwd: string | undefined;
let runKeybindHandler: (id: string) => Promise<void>;
let bellHandler: NiwaBellHandler | null;
let runDefaultBell: (event: NiwaBellEvent) => void;
let linkConfig: ResolvedLinkConfig;
let linkHandler: NiwaLinkHandler | null;
let runDefaultOpenLink: (event: NiwaLinkEvent) => void;

// WSLディストロの増減は稀なイベントのため起動時に1回だけ検出し、ホットリロードのたびには
// wsl.exeを呼び直さない（アプリ再起動で反映されれば十分という判断）
const detectedShellProfiles = await detectShellProfiles();

const persisted = await loadPersistedState(persistedFilePath());
const restoreFrom = persisted.kind === "restored" ? persisted.state : null;
if (persisted.kind === "unreadable") {
  persistBlockedReason = persisted.reason;
  console.log(`[bun] failed to load persisted state, saving is disabled: ${persisted.reason}`);
}

// ElectrobunのUtils.showNotificationはWindows実機で機能せず（windows-notification.ts参照）、
// macOSではクリックされた通知を識別できない（mac-notification.ts参照）ため、両OSとも自前実装に
// 差し替える。macOSのヘルパーが未ビルドの場合だけElectrobun実装へフォールバックする
const macNotifier = createMacNotifier();
// 通知のクリックはネイティブ側のキューに積まれるだけなので、ここで取り出して通知元タブへ遷移する
// （JSCallbackで直接受けない理由はsrc/native/macnotify.m参照）。遷移先のタブが既に閉じられていれば何もしない
const macNotificationClickPoller = macNotifier
  ? createNotificationClickPoller({
      poll: () => macNotifier.pollClickedTabId(),
      onClick: (tabId) => {
        if (!windowManager.showTab(tabId as TabId)) return;
        activateWindow(windowManager.windowIdOfTab(tabId as TabId));
      },
    })
  : null;
const sendNotification: (opts: NiwaNotifyOptions) => void =
  process.platform === "win32"
    ? sendWindowsNotification
    : macNotifier
      ? (opts) => {
          macNotifier.send(opts);
          if (opts.tabId !== undefined) macNotificationClickPoller?.notifySent();
        }
      : Utils.showNotification;

// 復元が普段どおりに進まなかったことはユーザーに気づいてもらう必要がある。
// バックアップから拾った場合は直前の変更が落ちている可能性があり、読めなかった場合は
// この起動のあいだレイアウトが保存されない
if (persisted.kind === "restored" && persisted.fromBackup) {
  console.log(
    `[bun] restored persisted state from backup: ${backupFilePathOf(persistedFilePath())}`,
  );
  sendNotification({
    title: "前回の状態をバックアップから復元しました",
    body: `${persistedFilePath()}が読めなかったため、1世代前の控えから復元しました`,
  });
} else if (persisted.kind === "unreadable") {
  sendNotification({
    title: "前回の状態を復元できません",
    body: `上書きを防ぐため、この起動ではレイアウトを保存しません: ${persisted.reason}`,
  });
}

// Boardに紐づくワークツリーが消えていないかの監視。renderのたびに同期statを打つわけにいかないため
// キャッシュ越しに引く（dir-existence.ts）
const worktreeExistence = createDirExistenceCache({ onChange: scheduleRenderAll });

// niwa.tile/tab/popup等のAPI（設定ファイルの関数ハンドラから呼ばれる）がwindowManagerを
// 操作するため、config読み込み（refreshConfig）より先にwindowManagerを作る必要がある。
// getDefaultShell/getDefaultCwdは遅延評価のクロージャなので、生成時点でdefaultShell等が
// 未確定（refreshConfig未実行）でも問題ない
const windowManager = createWindowManager({
  initialCols: 80,
  initialRows: 24,
  onDirty,
  createSession: createAppSession,
  platform: HOST_PLATFORM,
  popupCaptureFiles,
  restoreFrom,
  getDefaultShell: () => defaultShell,
  getDefaultCwd: () => workspaceDefaultCwd,
  // 新しいタブを開く瞬間にしか通らないので、ここだけは同期のstatで最新の存在を確かめる
  // （紐づけ先が消えていると気づかずPTYの起動自体が失敗するため）
  getNewTabCwd: (worktreePath) =>
    resolveBoardNewTabCwd(boardConfig.newTabCwd, worktreePath, dirExistsSync),
  getBoardNaming: () => boardConfig.naming,
  getMaxScrollback: () => terminalConfig.scrollback,
  // PTYを起動する瞬間（Boardを初めて表示した時）に判定するので、設定の読み込みが済んだ後の値が使われる
  resolveResumeCommand: (command, override) => {
    if (!isBoardResumeEnabled(override, resumeConfig.enabled)) return null;
    const decision = decideResumeCommand(command, resumeConfig.allow);
    return decision.ok ? decision.command : null;
  },
  isWorktreeMissing: (worktreePath) => worktreeExistence.isMissing(worktreePath),
  onBell: handleBell,
  onWindowOpened: (windowId) => {
    createWindowView(windowId, frameForNewWindow());
  },
  onWindowClosed: (windowId) => {
    finalizeWindow(windowId, true);
  },
  onAllWindowsClosed: () => {
    console.log("all windows closed, exiting");
    // 最後の1枚をCLI（`window close`・`tab close`）から閉じた場合、ここで同期的にexitすると
    // レスポンスを返す前にプロセスが消え、CLI側には接続エラーだけが残る。
    // 返し終える余地を残してから落とす
    setTimeout(() => {
      cleanup();
      process.exit(0);
    }, EXIT_GRACE_MS);
  },
});

/**
 * タブがBEL文字を出力した時の処理。niwa.on("bell", ...)が登録されていればそちらへ丸ごと委ね、
 * 無ければ既定の処理（マーク＋画面に出ていないタブなら通知）を行う
 */
function handleBell(tabId: TabId): void {
  const location = windowManager.locateTab(tabId);
  if (!location) return;
  const windowId = windowManager.windowIdOfTab(tabId);
  const agentStatus = windowManager.getTabVar(tabId, AGENT_STATUS_TAB_VAR);
  const event: NiwaBellEvent = {
    tabId,
    tabName: windowManager.getTabName(tabId),
    tileId: location.tileId,
    boardId: location.boardId,
    workspaceId: location.workspaceId,
    // ベルを鳴らしたタブが載っているウィンドウのフォーカス状態。別ウィンドウを見ている間の
    // ベルは「手が離れている」扱いにしたいので、アプリ全体ではなくウィンドウ単位で見る
    windowFocused: windowId !== null && (views.get(windowId)?.focused ?? false),
    visible: windowManager.isTabVisible(tabId),
    agentStatus: agentStatus.found ? agentStatus.value : null,
  };
  if (!bellHandler) {
    runDefaultBell(event);
    return;
  }
  Promise.resolve(bellHandler(event)).catch((err: unknown) => {
    console.log(`[bun] bell handler failed: ${String(err)}`);
  });
}

/**
 * タブのあるタイルのid。ポップアップのタブはタイルに属さず所在を引けないため、フォーカス中の
 * タイルで代える（タイルが1つも無ければ空文字列）
 */
function tileIdForTabOrFocused(tabId: TabId): string {
  return windowManager.locateTab(tabId)?.tileId ?? windowManager.getFocusedTileId() ?? "";
}

/**
 * ターミナル出力の中のリンクがクリックされた時の処理。niwa.on("open-link", ...)が登録されて
 * いればそちらへ丸ごと委ね、無ければ既定の処理（link.openの設定に従って開く）を行う。
 * URLはPTY越しの出力（リモートホスト由来を含む）なので、どちらへ渡す前にもスキームを検証する
 */
function handleOpenLink(tabId: TabId, url: string, text: string): void {
  if (!isAllowedLinkUrl(url)) {
    console.log(`[bun] blocked opening link with disallowed scheme: ${url}`);
    return;
  }
  // タイルが1つも無いと空文字列になり、既定の処理はブラウザタブを作れず外部ブラウザへ倒れる
  const tileId = tileIdForTabOrFocused(tabId);
  const cwd = windowManager.getTabVar(tabId, "cwd");
  const event: NiwaLinkEvent = {
    url,
    text,
    tabId,
    tileId,
    cwd: cwd.found ? cwd.value : undefined,
  };
  if (!linkHandler) {
    runDefaultOpenLink(event);
    return;
  }
  Promise.resolve(linkHandler(event)).catch((err: unknown) => {
    console.log(`[bun] open-link handler failed: ${String(err)}`);
  });
}

function currentCopyModeKeymap(): CompiledCopyModeKeymap {
  if (copyModeKeymapCache?.source !== keybindings) {
    copyModeKeymapCache = { source: keybindings, keymap: compileCopyModeKeymap(keybindings) };
  }
  return copyModeKeymapCache.keymap;
}

function currentConfigSummary(): ConfigSummary {
  return buildConfigSummary({
    configFile: configFilePath(),
    configFileLoaded: userConfigLoaded,
    loadError: configLoadError,
    diagnostics: configDiagnostics,
    appearance: effectiveAppearance(),
    baseFontSize: appearance.fontSize,
    baseLineHeight: appearance.lineHeight,
    keybindings,
    browser,
    customViews,
    commandTemplates: commandTemplates.resolved(),
    defaultShell,
    shellProfiles,
    layouts,
    mouse,
    workspaceDefaultCwd,
    board: boardConfig,
    resume: resumeConfig,
    sidebar: sidebarConfig,
    terminal: terminalConfig,
    statusBar: statusBarDefinition,
    sidebarToolbar: sidebarToolbarDefinition,
    link: linkConfig,
  });
}

/** 設定を一度でも適用したか。falseの間は失敗しても既定値を当てるしかない（残せる前の状態が無い） */
let configApplied = false;

/**
 * 設定ファイルを読み直して適用する。読めなかったときは既に適用済みの設定をそのまま残す:
 * 全項目を既定値へ落とすと、設定ファイル1箇所のtypoでprefixもテーマもカスタムビューも
 * 同時に消え、編集を戻すための操作すら効かなくなる。
 * 読めなかったことはconsole.logだけでは気づけないためデスクトップ通知でも知らせる
 * （同じ理由で直った時も1回だけ知らせる）。
 */
async function refreshConfig(): Promise<void> {
  const next = await loadAndResolveConfig(
    configFilePath(),
    windowManager,
    detectedShellProfiles,
    sendNotification,
    () => handleConfigFileChanged(),
    (url) => Utils.openExternal(url),
    rememberedCommandTemplateValues,
    (templateId) =>
      rpcSendOf(windowManager.getFocusedWindowId())?.openCommandTemplate({ templateId }),
  );
  const outcome = decideConfigLoadOutcome({
    configFile: configFilePath(),
    loadError: next.loadError,
    previousError: configLoadError,
    alreadyApplied: configApplied,
  });
  configLoadError = next.loadError;
  if (outcome.notification) sendNotification(outcome.notification);
  if (!outcome.apply) return;

  ({
    userConfigLoaded,
    diagnostics: configDiagnostics,
    keybindings,
    appearance,
    browser,
    board: boardConfig,
    resume: resumeConfig,
    sidebar: sidebarConfig,
    terminal: terminalConfig,
    statusBar: statusBarDefinition,
    sidebarToolbar: sidebarToolbarDefinition,
    customViews,
    customViewHandlers,
    hoverButtons,
    hoverButtonsHandle,
    commandTemplates,
    defaultShell,
    shellProfiles,
    layouts,
    mouse,
    selectionMenu,
    workspaceDefaultCwd,
    runKeybindHandler,
    bellHandler,
    runDefaultBell,
    link: linkConfig,
    linkHandler,
    runDefaultOpenLink,
  } = next);
  configApplied = true;
  const homeDirOf = (ctx: StatusBarContext): string =>
    (ctx.boardId !== null
      ? wslHomes.homeOf(windowManager.getBoardFocusedShell(ctx.boardId))
      : undefined) ?? homedir();
  statusBarHandle?.dispose();
  statusBarHandle = createStatusBar(next.statusBar, next.niwa, {
    send: (windowId, values) => rpcSendOf(windowId)?.statusBarValues({ values }),
    homeDirOf,
    hidden: uiState.statusBarHidden,
  });
  sidebarToolbarHandle?.dispose();
  sidebarToolbarHandle = createSidebarToolbar(next.sidebarToolbar, next.niwa, {
    send: (windowId, values) => rpcSendOf(windowId)?.sidebarToolbarValues({ values }),
    homeDirOf,
  });
  // 起動済みのタブはgetMaxScrollbackを読み直さないため、ここで今の値を配って回る
  windowManager.applyMaxScrollback(terminalConfig.scrollback);
  // 自動名は付いた時点の方式で固定されるので、方式を変えた分をここで付け直す
  windowManager.refreshBoardAutoNames();
}

// エディタ向けの型の同期は設定の読み込みに関係しないので、起動を待たせない
void syncConfigTypesOnStartup();
await refreshConfig();

async function syncConfigTypesOnStartup(): Promise<void> {
  const buildDir = findConfigTypesBuildDir();
  if (!buildDir) {
    console.log("[bun] config types not found, skipped syncing (run preBuild)");
    return;
  }
  try {
    if (await syncConfigTypes(configDirPath(), buildDir)) {
      console.log("[bun] config types synced");
    }
  } catch (err) {
    console.log(`[bun] failed to sync config types: ${String(err)}`);
  }
}

/**
 * 起動時レイアウト。restoreMode: "layout"のBoardは、保存した骨格ではなく
 * configのlayoutsプリセットで組み直す（タブのcommandも再実行される）。該当Boardは
 * workspace-manager側で骨格を復元せず単一タブの状態で作られているので、ここで組み立てる。
 *
 * 実行タイミングはconfig読み込み直後・BrowserView生成前に固定する。この時点では全タブが
 * まだPTY起動保留中（spawnSessionPending）で、プリセットのcommandも
 * sendInitialCommandで保留キューへ積まれるため、実測cols/rowsが確定してから正しいサイズで
 * 一度だけシェルが起動する。プリセットが見つからない場合は単一タブのまま残し、
 * ユーザーが気づけるよう通知する。
 *
 * projectRootが紐づいているBoardは、グローバル設定ではなくそのプロジェクトの
 * .niwaterm/config.tsから引く。起動時にはcwdが無いため探索は一切行わず、
 * 紐づけを作った時点で記録した解決元をそのまま読む。タブのcwdの基準も同じ理由で
 * 紐づけ時に記録したもの（tabCwd、無ければprojectRoot、無ければcwd）を使う
 */
async function applyStartupLayouts(): Promise<void> {
  for (const {
    boardId,
    preset,
    projectRoot,
    cwd,
    tabCwd,
    resumeOverride,
    resumeCommands,
  } of windowManager.listStartupLayoutBoards()) {
    // ビルトインは同名のユーザー定義プリセットが無いときだけ効く（resolveLayoutPresetByNameと同じ優先順位）
    const builtinName =
      !projectRoot && layouts[preset] === undefined && isBuiltinLayoutName(preset) ? preset : null;
    const layoutPreset = projectRoot
      ? await loadProjectPreset(projectRoot, preset)
      : layouts[preset];
    let result: ApplyLayoutResult;
    if (builtinName) {
      result = applyBuiltinLayout(windowManager, builtinName, boardId);
    } else if (layoutPreset) {
      result = applyLayoutPreset(windowManager, shellProfiles, layoutPreset, "replace", boardId, {
        ...(projectRoot ? { projectRoot } : {}),
        ...(cwd !== undefined ? { invocationCwd: cwd } : {}),
        ...(tabCwd !== undefined ? { tabBaseCwd: tabCwd } : {}),
        resume: { commands: resumeCommands, override: resumeOverride, allow: resumeConfig.allow },
      });
    } else {
      const source = projectRoot ? `${projectRoot}の.niwaterm/config.ts` : "設定";
      const message = `Board ${boardId}に紐づくレイアウトプリセット "${preset}" が${source}に見つかりません`;
      console.log(`[bun] ${message}`);
      sendNotification({ title: "起動時レイアウトを適用できません", body: message });
      continue;
    }
    if (!result.ok) {
      console.log(
        `[bun] failed to apply startup layout "${preset}" to ${boardId}: ${result.error}`,
      );
      sendNotification({
        title: "起動時レイアウトの適用に失敗しました",
        body: `${preset}: ${result.error}`,
      });
    }
  }
}

await applyStartupLayouts();

// 設定ファイル変更の検知→再読み込み→RPC送信をまとめて行う。実行中に次の変更が来たら
// 1回だけ追いかけて再実行する（多重実行の抑制）。scheduleRenderは無条件で呼ぶ:
// フォントサイズ変更でcols/rowsが変わらない場合でも、新しいcellWidth/cellHeightを
// 基準にカーソルpx位置を補正する必要があるため
let configReloadInFlight = false;
let configReloadPending = false;
async function handleConfigFileChanged(): Promise<void> {
  if (configReloadInFlight) {
    configReloadPending = true;
    return;
  }
  configReloadInFlight = true;
  try {
    await refreshConfig();
    sendConfig();
    scheduleRenderAll();
  } catch (err) {
    // ここまで漏れてくるのは設定の中身ではなくリロード処理自体の不具合。
    // 投げっぱなしにするとファイル監視のコールバック上でunhandled rejectionになる
    console.log(`[bun] config reload failed: ${String(err)}`);
    sendNotification({ title: "設定の再読み込みに失敗しました", body: String(err) });
  } finally {
    configReloadInFlight = false;
    if (configReloadPending) {
      configReloadPending = false;
      void handleConfigFileChanged();
    }
  }
}

/**
 * CLIへ渡すウィンドウ操作。closeWindowだけはwindow-manager直結にせず、閉じる前に
 * finalizeWindowを通す（OSのクローズボタンと同じ順序。window-manager側が先に畳むと
 * 持ち主が消えていて最終状態・ウィンドウ枠を書き出せない）
 */
const ipcWindowOps: WindowOps = {
  newWindow: (cwd) => windowManager.newWindow(cwd),
  closeWindow: (windowId) => {
    finalizeWindow(windowId, true);
    return windowManager.closeWindow(windowId);
  },
  listWindows: () => windowManager.listWindows(),
  windowIdOfTab: (tabId) => windowManager.windowIdOfTab(tabId),
  managerOf: (windowId) => windowManager.managerOf(windowId),
};

try {
  ipcServer = await createIpcServer(
    ipcSocketPath(),
    windowManager,
    () => customViews,
    (windowId) => activateWindow(windowId),
    createBrowserBridge(browserRpcOfTab),
    captureUrlScreenshot,
    () => shellProfiles,
    () => layouts,
    () => adjustFontSize(FONT_SIZE_STEP),
    () => adjustFontSize(-FONT_SIZE_STEP),
    () => resetFontSizeZoom(),
    sendNotification,
    () => keybindings,
    currentConfigSummary,
    ipcWindowOps,
    sendSidebarView,
    listHoverButtons,
    revealHoverButton,
    { refresh: refreshStatusBar, toggle: toggleStatusBar },
  );
  console.log(`[bun] ipc server listening on ${ipcSocketPath()}`);
} catch (err) {
  console.log(`[bun] failed to start ipc server: ${String(err)}`);
}

process.on("exit", cleanup);
process.on("SIGINT", () => {
  cleanup();
  process.exit(0);
});
process.on("SIGTERM", () => {
  cleanup();
  process.exit(0);
});

/**
 * ウィンドウ1枚ぶんのRPC。BrowserViewごとにトランスポートが紐づくため、rpcはウィンドウごとに
 * 作り直す必要がある。tileId・tabId等を伴う操作はwindow-manager.tsが持ち主のウィンドウへ
 * 振り分けるのでwindowIdを見ないが、「今のウィンドウに対して」という意味の操作
 * （ポップアップ・ワークスペース新規作成・フォーカス移動）だけはこのwindowIdを起点にする
 */
function createWindowRpc(windowId: WindowId) {
  return BrowserView.defineRPC<NiwaRPC>({
    // ナビゲーション待ち等は数秒かかりうるため長めに設定。実際のタイムアウト制御はmainview側の
    // 内部タイムアウト（execBrowserJs/browserNavigateハンドラ）が先に発火し、必ずresolveで返す。
    // これは万一ハンドラがハングした場合の最終防波堤
    maxRequestTime: 20000,
    handlers: {
      requests: {
        listBoardLayouts: async ({ boardId }: { boardId: BoardId }) => ({
          layouts: await listResolvedLayouts(
            windowManager.getBoardFocusedCwd(boardId),
            createLayoutSource(layouts),
          ),
        }),
        selectionMenuItems: async ({ tabId, text }: { tabId: TabId; text: string }) => {
          const cwd = windowManager.getTabVar(tabId, "cwd");
          return {
            items: await selectionMenu.build({
              text,
              tabId,
              tileId: tileIdForTabOrFocused(tabId),
              cwd: cwd.found ? cwd.value : undefined,
            }),
          };
        },
        hoverButtonItems: async ({ tabId, buttonId }: { tabId: TabId; buttonId: string }) => ({
          items: await hoverButtonsHandle.build(hoverButtonContextOf(tabId), buttonId),
        }),
        prepareCommandTemplate: async ({
          templateId,
          tabId,
        }: {
          templateId: string;
          tabId: TabId | null;
        }) => ({
          template: await commandTemplates.prepare(templateId, commandTemplateContextOf(tabId)),
        }),
      },
      messages: {
        log: ({ msg }: { msg: string }) => {
          console.log(`[view] ${msg}`);
        },
        ready: () => {
          const view = views.get(windowId);
          if (view) view.ready = true;
          // webviewが読み込み直されると保持していたパレット・画像も消えるため、差分判定を振り出しへ戻す
          views.get(windowId)?.lastPaletteCssByTabId.clear();
          views.get(windowId)?.sentKittyImageKeys.clear();
          scheduleRender(windowId);
          sendConfig(windowId);
          rpcSendOf(windowId)?.statusBarHidden({ hidden: uiState.statusBarHidden });
          statusBarHandle?.resend(windowId);
          sidebarToolbarHandle?.resend(windowId);
          focusWebviewOnce(windowId);
        },
        input: ({ tabId, data }: { tabId: TabId; data: string }) => {
          windowManager.handleInput(tabId, data);
        },
        paste: ({ tabId, data }: { tabId: TabId; data: string }) => {
          windowManager.handlePaste(tabId, data);
        },
        mouseEvent: ({ tabId, event }: { tabId: TabId; event: MouseEventInput }) => {
          windowManager.handleMouseEvent(tabId, event);
        },
        enterCopyMode: ({
          tabId,
          selection,
        }: {
          tabId: TabId;
          selection?: CopyModeInitialSelection;
        }) => {
          windowManager.enterCopyMode(tabId, selection);
        },
        copyModeKey: ({
          tabId,
          keys,
          text,
        }: {
          tabId: TabId;
          keys: string[];
          text: string | null;
        }) => {
          windowManager.handleCopyModeKey(tabId, {
            key: { keys, text },
            keymap: currentCopyModeKeymap(),
            runHandler: (handlerId) => {
              runKeybindHandler(handlerId).catch((err: unknown) => {
                console.log(`[bun] keybind handler error: ${String(err)}`);
              });
            },
          });
        },
        scroll: ({ tabId, deltaLines }: { tabId: TabId; deltaLines: number }) => {
          windowManager.handleScroll(tabId, deltaLines);
        },
        scrollToTop: ({ tabId }: { tabId: TabId }) => {
          windowManager.handleScrollToTop(tabId);
        },
        scrollToBottom: ({ tabId }: { tabId: TabId }) => {
          windowManager.handleScrollToBottom(tabId);
        },
        jumpPrompt: ({ tabId, direction }: { tabId: TabId; direction: "up" | "down" }) => {
          windowManager.handleJumpPrompt(tabId, direction);
        },
        copySelection: ({ text }: { text: string }) => {
          writeClipboardText(text);
        },
        submitCommandTemplate: ({
          templateId,
          tabId,
          values,
          action,
        }: {
          templateId: string;
          tabId: TabId | null;
          values: Record<string, string>;
          action: CommandTemplateAction;
        }) => {
          submitCommandTemplate(windowId, templateId, tabId, values, action);
        },
        pasteFromClipboard: ({ tabId }: { tabId: TabId }) => {
          void readClipboardText().then((text) => {
            if (text) windowManager.handlePaste(tabId, text);
          });
        },
        openLink: ({ tabId, url, text }: { tabId: TabId; url: string; text: string }) => {
          handleOpenLink(tabId, url, text);
        },
        resize: (p: {
          tabId: TabId;
          cols: number;
          rows: number;
          cellWidth: number;
          cellHeight: number;
        }) => {
          windowManager.handleResize(p.tabId, p.cols, p.rows, p.cellWidth, p.cellHeight);
        },
        splitTile: ({ tileId, orientation }: { tileId: TileId; orientation: SplitOrientation }) => {
          windowManager.splitTile(tileId, orientation);
        },
        newTab: ({
          tileId,
          shellProfileId,
          cwd,
        }: {
          tileId: TileId;
          shellProfileId?: string;
          cwd?: string;
        }) => {
          const resolved = resolveShellProfileCommand(shellProfiles, shellProfileId);
          if (!resolved.ok) {
            console.log(`[bun] ${resolved.error}`);
            return;
          }
          windowManager.newTab(tileId, resolved.command, cwd);
        },
        newBrowserTab: ({ tileId, url }: { tileId: TileId; url?: string }) => {
          windowManager.newBrowserTab(tileId, url ?? browser.defaultUrl);
        },
        browserUrlChanged: ({ tabId, url }: { tabId: TabId; url: string }) => {
          windowManager.setBrowserTabUrl(tabId, url);
        },
        newCustomViewTab: ({ tileId, viewId }: { tileId: TileId; viewId?: string }) => {
          const view = findCustomView(viewId);
          if (!view) {
            console.log(
              `[bun] customView not found; ignoring newCustomViewTab (viewId: ${viewId ?? "(first)"})`,
            );
            return;
          }
          windowManager.newBrowserTab(tileId, view.url);
        },
        openPopup: () => {
          windowManager.openPopup(undefined, windowId);
        },
        closePopup: () => {
          windowManager.closePopup(windowId);
        },
        togglePopupVisibility: () => {
          windowManager.togglePopupVisibility(windowId);
        },
        setPopupGeometry: (g: PopupGeometry) => {
          windowManager.setPopupGeometry(g, windowId);
        },
        promotePopup: () => {
          windowManager.promotePopup(windowId);
        },
        zoomFontSize: ({ delta }: { delta: number }) => {
          adjustFontSize(delta);
        },
        resetFontSizeZoom: () => {
          resetFontSizeZoom();
        },
        switchTab: ({ tileId, tabId }: { tileId: TileId; tabId: TabId }) => {
          windowManager.switchTab(tileId, tabId);
        },
        moveTab: ({
          fromTileId,
          tabId,
          toTileId,
        }: {
          fromTileId: TileId;
          tabId: TabId;
          toTileId: TileId;
        }) => {
          windowManager.moveTab(fromTileId, tabId, toTileId);
        },
        moveTabToSplit: ({
          fromTileId,
          tabId,
          targetTileId,
          orientation,
          placement,
        }: {
          fromTileId: TileId;
          tabId: TabId;
          targetTileId: TileId;
          orientation: SplitOrientation;
          placement: SplitPlacement;
        }) => {
          windowManager.moveTabToSplit(fromTileId, tabId, targetTileId, orientation, placement);
        },
        closeTab: ({ tileId, tabId }: { tileId: TileId; tabId: TabId }) => {
          windowManager.closeTab(tileId, tabId);
        },
        restartTab: ({ tabId }: { tabId: TabId }) => {
          windowManager.respawnTab(tabId);
        },
        focusTile: ({ tileId }: { tileId: TileId }) => {
          windowManager.focusTile(tileId);
        },
        focusDirection: ({ direction }: { direction: "up" | "down" | "left" | "right" }) => {
          windowManager.focusDirection(direction, windowId);
        },
        toggleZoomTile: ({ tileId }: { tileId: TileId }) => {
          windowManager.toggleZoomTile(tileId);
        },
        setTabAutoZoom: ({ tabId, enabled }: { tabId: TabId; enabled: boolean }) => {
          windowManager.setTabAutoZoom(tabId, enabled);
        },
        resizeTileInDirection: ({ direction }: { direction: "up" | "down" | "left" | "right" }) => {
          const tileId = windowManager.getFocusedTileId(windowId);
          if (!tileId) return;
          windowManager.resizeTileInDirection(tileId, direction, DEFAULT_RESIZE_AMOUNT);
        },
        resizeSplit: ({ splitId, ratio }: { splitId: TileId; ratio: number }) => {
          windowManager.resizeSplit(splitId, ratio);
        },
        newWorkspace: () => {
          windowManager.newWorkspace(undefined, windowId);
        },
        newWindow: () => {
          windowManager.newWindow();
        },
        // 閉じる順序はCLIの`window close`（ipcWindowOps）と揃える。window-manager側を先に畳むと
        // 持ち主が消えていて最終状態・ウィンドウ枠を書き出せない
        closeWindow: () => {
          finalizeWindow(windowId, true);
          windowManager.closeWindow(windowId);
        },
        quitApp: () => {
          quitApp();
        },
        switchWorkspace: ({ workspaceId }: { workspaceId: WorkspaceId }) => {
          windowManager.switchWorkspace(workspaceId);
        },
        moveWorkspace: ({
          workspaceId,
          toIndex,
        }: {
          workspaceId: WorkspaceId;
          toIndex: number;
        }) => {
          windowManager.moveWorkspace(workspaceId, toIndex);
        },
        closeWorkspace: ({ workspaceId }: { workspaceId: WorkspaceId }) => {
          windowManager.closeWorkspace(workspaceId);
        },
        newBoard: ({ workspaceId, cwd }: { workspaceId: WorkspaceId; cwd?: string }) => {
          windowManager.newBoard(workspaceId, cwd);
        },
        switchBoard: ({ boardId }: { boardId: BoardId }) => {
          windowManager.switchBoard(boardId);
        },
        moveBoard: ({ boardId, toIndex }: { boardId: BoardId; toIndex: number }) => {
          windowManager.moveBoard(boardId, toIndex);
        },
        moveBoardToWorkspace: ({
          boardId,
          workspaceId,
          toIndex,
        }: {
          boardId: BoardId;
          workspaceId: WorkspaceId;
          toIndex?: number;
        }) => {
          windowManager.moveBoardToWorkspace(boardId, workspaceId, toIndex);
        },
        closeBoard: ({ boardId }: { boardId: BoardId }) => {
          windowManager.closeBoard(boardId);
        },
        renameTab: ({ tabId, name }: { tabId: TabId; name: string }) => {
          windowManager.setTabName(tabId, name);
        },
        renameTile: ({ tileId, name }: { tileId: TileId; name: string }) => {
          windowManager.setTileName(tileId, name);
        },
        renameWorkspace: ({ workspaceId, name }: { workspaceId: WorkspaceId; name: string }) => {
          windowManager.setWorkspaceName(workspaceId, name);
        },
        renameBoard: ({ boardId, name }: { boardId: BoardId; name: string }) => {
          windowManager.setBoardName(boardId, name);
        },
        setBoardPhase: ({ boardId, phase }: { boardId: BoardId; phase: string | null }) => {
          windowManager.setBoardPhase(boardId, phase);
        },
        setBoardResume: ({ boardId, resume }: { boardId: BoardId; resume: boolean | null }) => {
          windowManager.setBoardResume(boardId, resume);
        },
        setBoardWorktreePath: ({ boardId, path }: { boardId: BoardId; path: string | null }) => {
          // 入力欄の初期値はそのBoardのフォーカス中タブのcwdなので、相対パスもそのタブ起点で解決する
          const resolved =
            path === null
              ? null
              : resolveWorktreeInputPath(
                  path,
                  windowManager.getBoardFocusedCwd(boardId),
                  windowManager.getBoardFocusedShell(boardId),
                  HOST_PLATFORM,
                );
          windowManager.setBoardWorktreePath(boardId, resolved);
        },
        removeBoardWorktree: ({
          boardId,
          deleteBranch,
          force,
        }: {
          boardId: BoardId;
          deleteBranch: boolean;
          force: boolean;
        }) => {
          const worktreePath = windowManager.getBoardWorktreePath(boardId);
          if (worktreePath === null) {
            console.log(`[bun] board has no worktree; ignoring removeBoardWorktree (${boardId})`);
            return;
          }
          const invocation = buildWorktreeRemoveInvocation(APP_VARIANT, worktreePath, {
            deleteBranch,
            force,
          });
          if (!invocation) {
            console.log(
              `[bun] cannot quote worktree path; ignoring removeBoardWorktree (${worktreePath})`,
            );
            return;
          }
          const tabId = windowManager.openPopup({ ...invocation, holdOnExit: true }, windowId);
          if (!tabId) console.log("[bun] a popup is already open; ignoring removeBoardWorktree");
        },
        applyBoardLayout: ({
          boardId,
          preset,
          trust,
        }: {
          boardId: BoardId;
          preset: string;
          trust?: boolean;
        }) => {
          // 解決起点はそのBoardのフォーカス中タブのcwd。そのタブで`niwa layout apply`を
          // 叩いたのと同じ解決になり、プロジェクトローカルのプリセットも同じ顔ぶれで引ける
          const cwd = windowManager.getBoardFocusedCwd(boardId);
          applyAndBindStartupLayout(windowManager, shellProfiles, createLayoutSource(layouts), {
            boardId,
            preset,
            ...(cwd !== undefined ? { cwd } : {}),
            ...(trust !== undefined ? { trust } : {}),
          })
            .then((result) => {
              if (result.ok) return;
              console.log(`[bun] applyBoardLayout failed: ${result.error}`);
              sendNotification({ title: "レイアウトを適用できません", body: result.error });
            })
            .catch((err: unknown) => {
              console.log(`[bun] applyBoardLayout error: ${String(err)}`);
            });
        },
        clearBoardStartup: ({ boardId }: { boardId: BoardId }) => {
          windowManager.setBoardStartup(boardId, null);
        },
        windowFocusChanged: ({ focused }: { focused: boolean }) => {
          const view = views.get(windowId);
          if (view) view.focused = focused;
          if (!focused) return;
          // id省略の操作（CLIの`workspace new`等）の対象は、最後にフォーカスされたウィンドウにする
          windowManager.setFocusedWindow(windowId);
          // フォーカスが戻った時点で見えているタブのベルを既読にするため、描画をやり直す
          scheduleRender(windowId);
        },
        runKeybindHandler: ({ handlerId }: { handlerId: string }) => {
          runKeybindHandler(handlerId).catch((err: unknown) => {
            console.log(`[bun] keybind handler error: ${String(err)}`);
          });
        },
        runSelectionMenuItem: ({ id }: { id: string }) => {
          void selectionMenu.run(id);
        },
        runHoverButtonItem: ({
          tabId,
          buttonId,
          id,
        }: {
          tabId: TabId;
          buttonId: string;
          id: string;
        }) => {
          void hoverButtonsHandle.run(tabId, buttonId, id);
        },
        runStatusBarItem: ({ id }: { id: string }) => {
          void statusBarHandle?.run(windowId, id);
        },
        runSidebarToolbarItem: ({ id }: { id: string }) => {
          void sidebarToolbarHandle?.run(windowId, id);
        },
        toggleStatusBar: () => {
          toggleStatusBar();
        },
        refreshStatusBar: () => {
          refreshStatusBar();
        },
        customViewCall: ({
          callId,
          viewId,
          name,
          payload,
        }: {
          callId: string;
          viewId: string;
          name: string;
          payload: unknown;
        }) => {
          void customViewHandlers
            .run(viewId, name, payload)
            .then((result) => sendCustomViewCallResult(callId, result));
        },
        reloadConfig: () => {
          handleConfigFileChanged().catch((err: unknown) => {
            console.log(`[bun] manual config reload error: ${String(err)}`);
          });
        },
      },
    },
  });
}

/** そのタブが載っているウィンドウのwebviewへブラウザタブ操作を投げるためのrpc */
function browserRpcOfTab(tabId: TabId) {
  const windowId = windowManager.windowIdOfTab(tabId);
  const rpc = windowId !== null ? (views.get(windowId)?.browserWindow.webview.rpc as any) : null;
  if (rpc) return rpc;
  // ウィンドウが閉じた直後のCLI操作等。エラーとして返せばCLI側が理由を表示できる
  const unavailable = async () => ({
    ok: false as const,
    error: `window not found for tab: ${tabId}`,
  });
  return { request: { browserNavigate: unavailable, execBrowserJs: unavailable } };
}

interface DisplayInfo {
  workArea: ScreenArea;
  isPrimary: boolean;
}

/** プライマリを先頭にした各ディスプレイの作業領域。取得できない環境では空配列 */
function screenWorkAreas(): ScreenArea[] {
  try {
    const displays = Screen.getAllDisplays() as DisplayInfo[];
    return displays
      .slice()
      .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
      .map((display) => display.workArea)
      .filter((area) => area.width >= 1 && area.height >= 1);
  } catch (err: unknown) {
    console.log(`[bun] failed to query displays: ${String(err)}`);
    return [];
  }
}

// 透過の有無・タイトルバーの有無はどちらもウィンドウ生成時にしか決められない
// （Electrobunに実行時の切り替えAPIが無い）。設定を変えたときは再起動が必要
const isBackgroundTransparent = appearance.backgroundOpacity < 1;
const isTitleBarHidden = appearance.titleBar === "hidden";

/** 一時ウィンドウを重ねて開くときのずらし幅（px）。真下に重なって見失うのを防ぐ */
const WINDOW_CASCADE_OFFSET = 28;

/** 一時ウィンドウの枠。既定の枠を、今開いているウィンドウの枚数ぶんだけずらす */
function frameForNewWindow(): WindowFrame {
  const base = defaultWindowFrame(screenWorkAreas());
  const offset = WINDOW_CASCADE_OFFSET * views.size;
  return { ...base, x: base.x + offset, y: base.y + offset };
}

/**
 * 保存する値はネイティブ側の外枠（getFrame）から取り直す。move/resizeイベントが持つ
 * width/heightはwebview（クライアント領域）のサイズで、ウィンドウ生成時に渡す外枠より
 * タイトルバー・枠の分だけ小さいため、イベント値をそのまま保存すると起動のたびに縮んでいく。
 * 最小化中など復元に使えない値のときは、直前に控えた値を残す
 */
function captureWindowFrame(view: WindowView) {
  let frame: WindowFrame;
  try {
    frame = view.browserWindow.getFrame();
  } catch (err: unknown) {
    console.log(`[bun] failed to read window frame: ${String(err)}`);
    return;
  }
  const rounded: WindowFrame = {
    x: Math.round(frame.x),
    y: Math.round(frame.y),
    width: Math.round(frame.width),
    height: Math.round(frame.height),
  };
  if (!isFrameRestorable(rounded, screenWorkAreas())) return;
  view.frame = rounded;
}

function saveWindowFrameNow(view: WindowView) {
  // 復元するのはメインウィンドウだけなので、一時ウィンドウの枠は保存しない
  if (!windowManager.isPersistent(view.windowId)) return;
  captureWindowFrame(view);
  try {
    saveWindowState(windowFramePath, view.frame);
  } catch (err: unknown) {
    console.log(`[bun] failed to save window frame: ${String(err)}`);
  }
}

// ウィンドウ枠の保存は500msでコアレスする（ドラッグ中はmove/resizeが連続で飛んでくる）
function scheduleWindowFrameSave(view: WindowView) {
  if (view.frameSaveScheduled) return;
  view.frameSaveScheduled = true;
  setTimeout(() => {
    view.frameSaveScheduled = false;
    if (!view.closed) saveWindowFrameNow(view);
  }, 500);
}

/**
 * ウィンドウが閉じたときの後始末。OSのクローズボタン（will-close/close）と、
 * 最後のタブが終了してwindow-manager側から畳まれた場合の両方から呼ばれるため冪等にする。
 * closeNativeはBrowserWindowをこちらから閉じる必要があるか（OS由来なら既に閉じている）
 */
function finalizeWindow(windowId: WindowId, closeNative: boolean): void {
  const view = views.get(windowId);
  if (!view || view.closed) return;
  view.closed = true;
  views.delete(windowId);
  statusBarHandle?.forget(windowId);
  sidebarToolbarHandle?.forget(windowId);
  // window-manager側から畳まれた場合、この時点で既にpersistent判定はfalseになっており
  // 中身も空なので保存は走らない（空のワークスペースで上書きしないための順序）
  saveWindowFrameNow(view);
  if (windowManager.isPersistent(windowId)) savePersistedStateOnExit();
  if (closeNative) view.browserWindow.close();
}

/** CLIの`tab focus`等からウィンドウを前面に出す。windowId省略時はフォーカス中ウィンドウ */
function activateWindow(windowId?: WindowId | null): void {
  const view = views.get(windowId ?? windowManager.getFocusedWindowId());
  view?.browserWindow.activate();
}

/** 起動直後に一度だけ、webviewの中身へOSキーボードフォーカスを渡す（readyは再送されうるので1回だけ） */
function focusWebviewOnce(windowId: WindowId): void {
  const view = views.get(windowId);
  if (!view || view.webviewFocused) return;
  view.webviewFocused = true;
  // WindowsではactivateWindow（ネイティブのactivateWindow）がwebviewのOSキーボードフォーカスを
  // 壊し、物理クリックまでキー入力が一切届かなくなる（docs/known-issues/windows-popup-activatewindow-focus-loss.md）。
  // 加えてウィンドウ生成時点ではWebView2のコントローラがまだ無く、生成時のactivateではweb contentへ
  // フォーカスが渡らない。showWindow(activate:true)ならネイティブ側がFocusActiveView()＝
  // MoveFocus(PROGRAMMATIC)まで行うため、webviewの準備ができたready受信時に一度だけ呼ぶ
  if (process.platform !== "win32") return;
  view.browserWindow.show();
}

function createWindowView(windowId: WindowId, frame: WindowFrame): WindowView {
  const browserWindow = new BrowserWindow({
    // 開発中ビルド(niwaterm-wip-dev)と普段遣いビルド(niwaterm-daily-dev)を同時に起動した際に
    // タイトルバーで見分けられるよう、実際のアプリ名をそのまま使う
    title: APP_VARIANT,
    url: "views://mainview/index.html",
    frame: {
      width: frame.width,
      height: frame.height,
      x: frame.x,
      y: frame.y,
    },
    // 透過ウィンドウはWebView2の背景色を透明にする副作用も持つため、実際に透かすときだけ有効にする。
    // 不透明度そのものはwebview側のCSSで決まる（WebView2のDefaultBackgroundColorは
    // アルファ0か255しか受け付けず、半透明を表現できない）
    transparent: isBackgroundTransparent,
    // "hidden"ではなく"hiddenInset"を使う。Windowsの"hidden"はWS_POPUPになってネイティブ枠ごと
    // 失われ、角丸・リサイズ・スナップが効かなくなる。"hiddenInset"はWS_CAPTION|WS_THICKFRAMEの
    // ままWM_NCCALCSIZEでキャプション領域だけ削るので枠の挙動が残る。
    // macOSではウィンドウ操作ボタンがコンテンツへ重なって残る
    titleBarStyle: isTitleBarHidden ? "hiddenInset" : "default",
    rpc: createWindowRpc(windowId),
  });

  if (isBackgroundTransparent) {
    // Electrobunが立てるWS_EX_LAYEREDのままだとネイティブ枠が描画されないため、
    // 生成後にDWM側の透過へ切り替える（詳細: src/native/winwindow.c）。
    // 未処理のウィンドウだけが対象なので、ウィンドウを開くたびに呼んでよい
    enableWindowTransparency();
  }

  const view: WindowView = {
    windowId,
    browserWindow,
    focused: true,
    webviewFocused: false,
    renderScheduled: false,
    lastPaletteCssByTabId: new Map(),
    sentKittyImageKeys: new Set(),
    lastHoverButtonTabs: "",
    frame,
    frameSaveScheduled: false,
    closed: false,
    ready: false,
  };
  views.set(windowId, view);

  browserWindow.on("move", () => scheduleWindowFrameSave(view));
  browserWindow.on("resize", () => scheduleWindowFrameSave(view));

  // Electrobunはアプリコードをbun Worker上で実行するため、Worker側で登録したprocess.on("exit")や
  // シグナルハンドラはアプリ終了時に発火しない（Electrobunがprocess.exitを上書きし、ネイティブ側の
  // quitGracefullyでプロセスを終わらせるため）。このためウィンドウを閉じただけではcleanup()＝
  // 全セッションのdispose()もIPCサーバーの停止も一度も走らず、Windows実機ではbridge-port・
  // niwaterm.sockが残留する（PTYの子プロセス自体はアプリのプロセス終了に伴いOSが回収するが、
  // killをOS任せにせず明示的に落とす）。そこでElectrobunのウィンドウ終了イベントから
  // そのウィンドウを畳み、最後の1枚が閉じた時点でcleanup()＋終了する。
  // will-closeはウィンドウを閉じる直前（ネイティブのcloseWindowより前）に発火する
  const onNativeClose = () => {
    finalizeWindow(windowId, false);
    windowManager.closeWindow(windowId);
  };
  browserWindow.on("will-close", onNativeClose);
  browserWindow.on("close", onNativeClose);

  // Windowsでのactivateはwebviewのキーボードフォーカスを壊すため、ここでは呼ばない
  // （focusWebviewOnceでready受信時にshowする）
  if (process.platform !== "win32") {
    browserWindow.activate();
  }

  return view;
}

// メインウィンドウだけは前回のサイズ・位置を復元する
createWindowView(
  windowManager.mainWindowId,
  resolveWindowFrame(loadWindowState(windowFramePath), screenWorkAreas()),
);

// Cmd+Q等のアプリ終了要求。ウィンドウのcloseイベントが来ないまま終わる経路のため、
// ここでもメインウィンドウの状態を書き出してから後始末する
Electrobun.events.on("before-quit", () => {
  for (const view of views.values()) {
    saveWindowFrameNow(view);
  }
  savePersistedStateOnExit();
  cleanup();
});

const configWatcher = watchConfigFile(configFilePath(), () => {
  void handleConfigFileChanged();
});

console.log("niwaterm started");
