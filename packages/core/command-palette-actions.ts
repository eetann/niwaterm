// コマンドパレットに表示するアクション一覧。KEYBIND_ACTIONS（command-palette自体は除く）を
// ラベル・アイコン・カテゴリと対応付ける。実行はtile-keybindings.tsのactionToTileCommand→
// 各アプリのコマンド処理へ委譲するため、ここでは表示情報のみを持つ。アイコンはlucideの名前で持ち、
// 部品への変換はapps/desktop/ui/icons.tsxが行う。
//
// 検索対象（CommandItemのvalue）は英語ラベル(labelEn)にしている。IME切り替えなしで
// 検索できるようにするための意図的な選択で、日本語ラベル(label)は補助として小さく表示するのみ。
import {
  type KeybindAction,
  type ResolvedBoardPhase,
  SET_BOARD_PHASE_PREFIX,
  SHOW_SIDEBAR_VIEW_PREFIX,
} from "@niwaterm/config";

export type CommandPaletteCategory =
  | "タイル"
  | "タブ"
  | "Board"
  | "ワークスペース"
  | "ウィンドウ"
  | "表示"
  | "編集"
  | "スクロール"
  | "設定"
  | "アプリ";

export interface CommandPaletteActionDef {
  action: Exclude<KeybindAction, "command-palette">;
  /** 検索対象・メイン表示に使う英語ラベル */
  labelEn: string;
  /** 補助として小さく表示する日本語ラベル */
  label: string;
  category: CommandPaletteCategory;
  /** lucideのアイコン名（kebab-case） */
  icon: string;
  /** fuzzy検索でヒットさせたい追加の別名等 */
  keywords?: string[];
  /** 取り返しのつかない操作。パレット上でアイコンを警告色にして、他の項目と見分けられるようにする */
  danger?: true;
}

export const COMMAND_PALETTE_ACTIONS: readonly CommandPaletteActionDef[] = [
  {
    action: "split-vertical",
    labelEn: "Split Tile Vertically",
    label: "タイルを垂直分割",
    category: "タイル",
    icon: "columns-2",
  },
  {
    action: "split-horizontal",
    labelEn: "Split Tile Horizontally",
    label: "タイルを水平分割",
    category: "タイル",
    icon: "rows-2",
  },
  {
    action: "close-tile",
    labelEn: "Close Tile/Tab",
    label: "タイル/タブを閉じる",
    category: "タイル",
    icon: "x",
  },
  {
    action: "focus-up",
    labelEn: "Focus Tile Above",
    label: "上のタイルへフォーカス移動",
    category: "タイル",
    icon: "arrow-up",
  },
  {
    action: "focus-down",
    labelEn: "Focus Tile Below",
    label: "下のタイルへフォーカス移動",
    category: "タイル",
    icon: "arrow-down",
  },
  {
    action: "focus-left",
    labelEn: "Focus Tile to the Left",
    label: "左のタイルへフォーカス移動",
    category: "タイル",
    icon: "arrow-left",
  },
  {
    action: "focus-right",
    labelEn: "Focus Tile to the Right",
    label: "右のタイルへフォーカス移動",
    category: "タイル",
    icon: "arrow-right",
  },
  {
    action: "resize-up",
    labelEn: "Resize Tile Up",
    label: "タイルを上方向へ拡大",
    category: "タイル",
    icon: "move-up",
  },
  {
    action: "resize-down",
    labelEn: "Resize Tile Down",
    label: "タイルを下方向へ拡大",
    category: "タイル",
    icon: "move-down",
  },
  {
    action: "resize-left",
    labelEn: "Resize Tile Left",
    label: "タイルを左方向へ拡大",
    category: "タイル",
    icon: "move-left",
  },
  {
    action: "resize-right",
    labelEn: "Resize Tile Right",
    label: "タイルを右方向へ拡大",
    category: "タイル",
    icon: "move-right",
  },
  {
    action: "toggle-zoom",
    labelEn: "Toggle Tile Zoom",
    label: "タイルの一時的なズーム表示を切り替え",
    category: "タイル",
    icon: "maximize-2",
    keywords: ["resize-pane -Z", "maximize"],
  },
  {
    action: "new-tab",
    labelEn: "New Tab",
    label: "新しいタブを開く",
    category: "タブ",
    icon: "plus",
  },
  {
    action: "new-browser-tab",
    labelEn: "New Browser Tab",
    label: "新しいブラウザタブを開く",
    category: "タブ",
    icon: "globe",
  },
  {
    action: "new-custom-view-tab",
    labelEn: "New Custom View Tab",
    label: "新しいカスタムビュータブを開く",
    category: "タブ",
    icon: "app-window",
  },
  {
    action: "focus-url-bar",
    labelEn: "Focus URL Bar",
    label: "ブラウザタブのURL欄へフォーカス",
    category: "タブ",
    icon: "link",
    keywords: ["address bar", "location", "url", "goto"],
  },
  {
    action: "reload-browser-tab",
    labelEn: "Reload Browser Tab",
    label: "ブラウザタブを再読み込み",
    category: "タブ",
    icon: "rotate-cw",
    keywords: ["refresh"],
  },
  {
    action: "hard-reload-browser-tab",
    labelEn: "Hard Reload Browser Tab",
    label: "ブラウザタブをキャッシュを使わずに再読み込み",
    category: "タブ",
    icon: "refresh-ccw-dot",
    keywords: ["super reload", "refresh", "cache", "no-cache"],
  },
  {
    action: "next-tab",
    labelEn: "Next Tab",
    label: "次のタブへ切り替え",
    category: "タブ",
    icon: "chevron-right",
  },
  {
    action: "prev-tab",
    labelEn: "Previous Tab",
    label: "前のタブへ切り替え",
    category: "タブ",
    icon: "chevron-left",
  },
  {
    action: "rename-tab",
    labelEn: "Rename Tab",
    label: "タブの名前を変更",
    category: "タブ",
    icon: "pencil",
    keywords: ["名前"],
  },
  {
    action: "restart-tab",
    labelEn: "Restart Tab",
    label: "タブを再起動",
    category: "タブ",
    icon: "refresh-cw",
    keywords: ["respawn-pane", "respawn"],
  },
  {
    action: "new-board",
    labelEn: "New Board",
    label: "新しいBoardを作成",
    category: "Board",
    icon: "square-plus",
    // 他のコマンド名を構成する単語（tmuxの対応コマンド名new-window等）はキーワードに入れない。
    // 詳細: docs/known-issues/cmdk-earlier-group-wins-over-better-match.md
    keywords: ["新規", "追加"],
  },
  {
    action: "close-board",
    labelEn: "Close Board",
    label: "Boardを削除",
    category: "Board",
    icon: "trash",
    keywords: ["削除", "閉じる"],
  },
  {
    action: "next-board",
    labelEn: "Next Board",
    label: "次のBoardへ切り替え",
    category: "Board",
    icon: "chevrons-right",
    keywords: ["next-window", "window"],
  },
  {
    action: "prev-board",
    labelEn: "Previous Board",
    label: "前のBoardへ切り替え",
    category: "Board",
    icon: "chevrons-left",
    keywords: ["previous-window", "window"],
  },
  {
    action: "move-board-up",
    labelEn: "Move Board Up",
    label: "Boardを上へ移動",
    category: "Board",
    icon: "chevron-up",
    keywords: ["reorder", "並び替え", "順番"],
  },
  {
    action: "move-board-down",
    labelEn: "Move Board Down",
    label: "Boardを下へ移動",
    category: "Board",
    icon: "chevron-down",
    keywords: ["reorder", "並び替え", "順番"],
  },
  {
    action: "move-board-to-workspace",
    labelEn: "Move Board to Workspace...",
    label: "Boardを別のワークスペースへ移動",
    category: "Board",
    icon: "folder-input",
    keywords: ["move-window", "window", "workspace", "ワークスペース", "移動"],
  },
  {
    action: "rename-board",
    labelEn: "Rename Board",
    label: "Boardの名前を変更",
    category: "Board",
    icon: "pencil",
    keywords: ["rename-window", "window", "名前"],
  },
  {
    action: "set-board-worktree",
    labelEn: "Set Board Worktree Directory",
    label: "Boardに紐づくワークツリーを設定",
    category: "Board",
    icon: "folder-git-2",
    keywords: ["worktree", "directory", "cwd", "ディレクトリ", "紐づけ"],
  },
  {
    action: "set-board-phase",
    labelEn: "Set Board Phase...",
    label: "Boardのフェーズを候補から選ぶ",
    category: "Board",
    icon: "tag",
    keywords: ["board phase", "フェーズ", "picker"],
  },
  {
    action: "clear-board-phase",

    labelEn: "Clear Board Phase",
    label: "Boardのフェーズを解除",
    category: "Board",
    icon: "tag",
    keywords: ["board phase", "フェーズ", "clear"],
  },
  {
    action: "clear-board-startup",
    labelEn: "Clear Board Startup Layout",
    label: "Boardの起動時レイアウトの紐づけを解除",
    category: "Board",
    icon: "layout-template",
    keywords: ["startup", "layout", "preset", "起動時レイアウト", "プリセット"],
  },
  {
    action: "new-workspace",
    labelEn: "New Workspace",
    label: "新しいワークスペースを作成",
    category: "ワークスペース",
    icon: "folder-plus",
  },
  {
    action: "rename-workspace",
    labelEn: "Rename Workspace",
    label: "ワークスペースの名前を変更",
    category: "ワークスペース",
    icon: "folder-pen",
    keywords: ["名前"],
  },
  {
    action: "close-workspace",
    labelEn: "Close Workspace",
    label: "ワークスペースを削除",
    category: "ワークスペース",
    icon: "folder-x",
    keywords: ["削除", "閉じる"],
  },
  {
    action: "new-window",
    labelEn: "New Window",
    label: "新しいウィンドウを開く",
    category: "ウィンドウ",
    icon: "app-window",
    keywords: ["window", "ウィンドウ", "新規"],
  },
  {
    action: "close-window",
    labelEn: "Close Window",
    label: "このウィンドウを閉じる",
    category: "ウィンドウ",
    icon: "square-x",
    keywords: ["window", "ウィンドウ", "閉じる"],
  },
  {
    action: "next-workspace",
    labelEn: "Next Workspace",
    label: "次のワークスペースへ切り替え",
    category: "ワークスペース",
    icon: "chevrons-right",
  },
  {
    action: "prev-workspace",
    labelEn: "Previous Workspace",
    label: "前のワークスペースへ切り替え",
    category: "ワークスペース",
    icon: "chevrons-left",
  },
  {
    action: "move-workspace-up",
    labelEn: "Move Workspace Up",
    label: "ワークスペースを上へ移動",
    category: "ワークスペース",
    icon: "chevron-up",
    keywords: ["reorder", "並び替え", "順番"],
  },
  {
    action: "move-workspace-down",
    labelEn: "Move Workspace Down",
    label: "ワークスペースを下へ移動",
    category: "ワークスペース",
    icon: "chevron-down",
    keywords: ["reorder", "並び替え", "順番"],
  },
  {
    action: "toggle-sidebar",
    labelEn: "Toggle Sidebar",
    label: "サイドバーの表示切り替え",
    category: "表示",
    icon: "panel-left",
  },
  {
    action: "next-sidebar-view",
    labelEn: "Next Sidebar View",
    label: "次のサイドバービューへ切り替え",
    category: "表示",
    icon: "chevrons-right",
    keywords: ["custom view", "workspaces", "カスタムビュー"],
  },
  {
    action: "prev-sidebar-view",
    labelEn: "Previous Sidebar View",
    label: "前のサイドバービューへ切り替え",
    category: "表示",
    icon: "chevrons-left",
    keywords: ["custom view", "workspaces", "カスタムビュー"],
  },
  {
    action: "toggle-status-bar",
    labelEn: "Toggle Status Bar",
    label: "ステータスバーの表示切り替え",
    category: "表示",
    icon: "panel-bottom",
    keywords: ["statusline", "ステータスライン"],
  },
  {
    action: "refresh-status-bar",
    labelEn: "Refresh Status Bar",
    label: "ステータスバーを再描画",
    category: "表示",
    icon: "refresh-cw",
    keywords: ["statusline", "ステータスライン", "reload"],
  },
  {
    action: "toggle-popup",
    labelEn: "Toggle Popup",
    label: "ポップアップの表示切り替え",
    category: "表示",
    icon: "picture-in-picture-2",
  },
  {
    action: "promote-popup",
    labelEn: "Promote Popup to Tab",
    label: "ポップアップをタブへ昇格",
    category: "表示",
    icon: "arrow-up-to-line",
    keywords: ["popup", "ポップアップ", "タブ", "昇格"],
  },
  {
    action: "jump-hint",
    labelEn: "Jump with Hints",
    label: "ヒントでジャンプ",
    category: "表示",
    icon: "crosshair",
    keywords: ["hint", "vimium", "label", "ラベル"],
  },
  {
    action: "copy-selection",
    labelEn: "Copy Selection",
    label: "選択範囲をコピー",
    category: "編集",
    icon: "copy",
  },
  {
    action: "copy-mode",
    labelEn: "Copy Mode",
    label: "vi風コピーモードに入る",
    category: "編集",
    icon: "text-cursor-input",
    keywords: ["vi", "vim", "select", "keyboard", "選択"],
  },
  {
    action: "paste-clipboard",
    labelEn: "Paste from Clipboard",
    label: "クリップボードから貼り付け",
    category: "編集",
    icon: "clipboard-paste",
  },
  {
    action: "scroll-page-up",
    labelEn: "Scroll Page Up",
    label: "1ページ分上へスクロール",
    category: "スクロール",
    icon: "arrow-up-to-line",
  },
  {
    action: "scroll-page-down",
    labelEn: "Scroll Page Down",
    label: "1ページ分下へスクロール",
    category: "スクロール",
    icon: "arrow-down-to-line",
  },
  {
    action: "scroll-to-top",
    labelEn: "Scroll to Top",
    label: "スクロールバック先頭へ移動",
    category: "スクロール",
    icon: "arrow-up-to-line",
    keywords: ["scrollback"],
  },
  {
    action: "scroll-to-bottom",
    labelEn: "Scroll to Bottom",
    label: "最新行へ移動",
    category: "スクロール",
    icon: "arrow-down-to-line",
    keywords: ["latest line"],
  },
  {
    action: "jump-prompt-up",
    labelEn: "Jump to Previous Prompt",
    label: "前のプロンプトへ移動",
    category: "スクロール",
    icon: "chevrons-up",
    keywords: ["osc133", "command", "shell integration", "コマンド"],
  },
  {
    action: "jump-prompt-down",
    labelEn: "Jump to Next Prompt",
    label: "次のプロンプトへ移動",
    category: "スクロール",
    icon: "chevrons-down",
    keywords: ["osc133", "command", "shell integration", "コマンド"],
  },
  {
    action: "increase-font-size",
    labelEn: "Increase Font Size",
    label: "フォントサイズを拡大",
    category: "表示",
    icon: "zoom-in",
    keywords: ["zoom in"],
  },
  {
    action: "decrease-font-size",
    labelEn: "Decrease Font Size",
    label: "フォントサイズを縮小",
    category: "表示",
    icon: "zoom-out",
    keywords: ["zoom out"],
  },
  {
    action: "reset-font-size",
    labelEn: "Reset Font Size",
    label: "フォントサイズをリセット",
    category: "表示",
    icon: "rotate-ccw",
    keywords: ["zoom reset"],
  },
  {
    action: "reload-config",
    labelEn: "Reload Config",
    label: "設定ファイルを再読み込み",
    category: "設定",
    icon: "rotate-cw",
    keywords: ["source-file", "config reload"],
  },
  {
    action: "show-config",
    labelEn: "Show Settings",
    label: "現在の設定値を表示",
    category: "設定",
    icon: "sliders-horizontal",
    keywords: ["config show", "font size", "settings"],
  },
  {
    action: "open-remote-access",
    labelEn: "Open Remote Access",
    label: "別のPC・スマホから繋げるようにする",
    category: "アプリ",
    icon: "globe",
    keywords: ["tailscale", "server remote open", "リモート"],
  },
  {
    action: "close-remote-access",
    labelEn: "Close Remote Access",
    label: "別のPC・スマホからの接続を閉じる",
    category: "アプリ",
    icon: "globe-lock",
    keywords: ["tailscale", "server remote close", "リモート"],
  },
  {
    action: "enable-server-autostart",
    labelEn: "Start Server at Login",
    label: "ログインしたときにサーバーを起動する",
    category: "アプリ",
    icon: "power",
    keywords: ["autostart", "server autostart set", "自動起動", "スタートアップ"],
  },
  {
    action: "disable-server-autostart",
    labelEn: "Don't Start Server at Login",
    label: "ログインしたときにサーバーを起動しない",
    category: "アプリ",
    icon: "power-off",
    keywords: ["autostart", "server autostart clear", "自動起動", "スタートアップ"],
  },
  // 「アプリ」カテゴリを末尾に置くのは、cmdkが先に並ぶカテゴリの項目を優先して選択状態にするため
  // （docs/known-issues/cmdk-earlier-group-wins-over-better-match.md）。全ウィンドウのプロセスが
  // まとめて落ちる操作なので、他のコマンドを検索したときに巻き込まれる側へ置く。
  // 同じ理由でkeywordsも他コマンドの名前を構成しない語だけに絞る
  {
    action: "quit-app",
    labelEn: "Quit niwaterm",
    label: "niwatermを終了する",
    category: "アプリ",
    icon: "triangle-exclamation-point",
    keywords: ["quit", "exit", "終了"],
    danger: true,
  },
];

/**
 * アクティブBoardへ作業フェーズを付ける項目。候補は設定ファイル次第で増減するため実行時に組み立てる。
 * フェーズ名で直接検索して1発で当てるための項目で、候補を見比べて選ぶ導線はKEYBIND_ACTIONS側の
 * set-board-phase（ピッカー）、解除はclear-board-phaseが担う

 */
export function boardPhaseActionDefs(
  phases: readonly ResolvedBoardPhase[],
): CommandPaletteActionDef[] {
  return phases.map((phase) => ({
    action: `${SET_BOARD_PHASE_PREFIX}${phase.id}`,
    labelEn: `Set Board Phase: ${phase.label}`,
    label: `Boardのフェーズを${phase.label}にする`,
    category: "Board",
    icon: "tag",
    keywords: ["board phase", "フェーズ", phase.id],
  }));
}

/** サイドバーのビューを直接出す項目。ビューは設定ファイル次第で増減するため実行時に組み立てる */
export function sidebarViewActionDefs(
  views: readonly { id: string; name: string }[],
): CommandPaletteActionDef[] {
  return views.map((view) => ({
    action: `${SHOW_SIDEBAR_VIEW_PREFIX}${view.id}`,
    labelEn: `Show Sidebar View: ${view.name}`,
    label: `サイドバーに${view.name}を表示`,
    category: "表示",
    icon: "panel-left",
    keywords: ["custom view", "sidebar", "カスタムビュー", view.id],
  }));
}
