// タイル操作のキーバインド。niwaterm.config.tsで自由に変更できる（compileKeybindingsでコンパイル済みのテーブルを受け取る）。
// アプリ固有の変換（KeyboardEventLike⇄DSL文字列、KeybindAction⇄TileCommand）をここで担い、
// 汎用的なDSLパース・コンパイルは@niwaterm/configパッケージ側が担う。
//
// tmux風のprefix方式: prefixキー（既定Ctrl+B）を押すと「2打目キー待ち」状態に入り、
// 次のkeydownで2打目キーテーブル（compiled.bindings）を引く。無効なキー・Escapeで
// 待ち状態はキャンセルされる。1回のkeydown処理で完結しないため、状態を保持する
// createKeybindResolverファクトリとして実装する（純粋関数のままでは表現できない）。

import {
  type BindingTarget,
  canonicalizeParsed,
  canonicalizeSecondKey,
  type CompiledKeybindings,
  isCustomBindingRef,
  type KeybindAction,
  parseSetBoardPhaseAction,
  parseShowSidebarViewAction,
  type SetBoardPhaseAction,
  type ShowSidebarViewAction,
} from "@niwaterm/config";

// keydown駆動でrepeat窓のタイムアウトを判定する（setTimeoutは使わない）ためのテスト用時刻注入。
// 省略時はDate.now
export type NowFn = () => number;

export type TileCommand =
  | { type: "split"; orientation: "horizontal" | "vertical" }
  | { type: "close" }
  | { type: "focus"; direction: "up" | "down" | "left" | "right" }
  | { type: "resize"; direction: "up" | "down" | "left" | "right" }
  | { type: "toggleZoom" }
  // niwa.keybindに関数ハンドラを渡したエントリ。実際の処理はbun側のniwa-api.tsで行う
  | { type: "custom"; handlerId: string }
  | { type: "newTab" }
  | { type: "newBrowserTab" }
  | { type: "newCustomViewTab" }
  | { type: "focusUrlBar" }
  // hardならキャッシュを使わずに読み直す（スーパーリロード）
  | { type: "reloadBrowserTab"; hard: boolean }
  | { type: "cycleTab"; delta: 1 | -1 }
  | { type: "renameTab" }
  | { type: "restartTab" }
  | { type: "newWorkspace" }
  | { type: "renameWorkspace" }
  | { type: "closeWorkspace" }
  | { type: "newWindow" }
  | { type: "closeWindow" }
  | { type: "newBoard" }
  | { type: "closeBoard" }
  | { type: "switchBoard"; delta: 1 | -1 }
  | { type: "moveBoard"; delta: 1 | -1 }
  | { type: "moveBoardToWorkspace" }
  | { type: "renameBoard" }
  | { type: "setBoardWorktree" }
  | { type: "setBoardPhase"; phase: string }
  | { type: "pickBoardPhase" }
  | { type: "clearBoardPhase" }
  | { type: "clearBoardStartup" }
  | { type: "switchWorkspace"; delta: 1 | -1 }
  | { type: "moveWorkspace"; delta: 1 | -1 }
  | { type: "toggleSidebar" }
  | { type: "cycleSidebarView"; delta: 1 | -1 }
  | { type: "showSidebarView"; viewId: string }
  | { type: "toggleStatusBar" }
  | { type: "refreshStatusBar" }
  | { type: "togglePopup" }
  | { type: "promotePopup" }
  | { type: "jumpHint" }
  | { type: "copySelection" }
  | { type: "copyMode" }
  | { type: "pasteClipboard" }
  | { type: "scrollPage"; direction: "up" | "down" }
  | { type: "scrollToEdge"; edge: "top" | "bottom" }
  | { type: "jumpPrompt"; direction: "up" | "down" }
  | { type: "commandPalette" }
  | { type: "increaseFontSize" }
  | { type: "decreaseFontSize" }
  | { type: "resetFontSize" }
  | { type: "reloadConfig" }
  | { type: "showConfig" }
  | { type: "openRemoteAccess" }
  | { type: "closeRemoteAccess" }
  | { type: "setServerAutostart"; enabled: boolean }
  | { type: "quitApp" };

// keydownイベントから使うプロパティだけを受け取る（テストでモックしやすくするため最小化）
// codeはCmd+Shift+[/]（Shiftで文字自体が変わるためkeyでは判定できない）にのみ使う
export interface KeyboardEventLike {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export type KeydownResult =
  | { kind: "command"; command: TileCommand }
  // prefix待ち状態への遷移・2打目キー入力・Escapeキャンセルなど、niwatermが処理を握った
  // （呼び出し側はpreventDefaultし、PTYへは何も送らない）
  | { kind: "consumed" }
  // 2打目キー待ち中にもう一度prefixが押された（tmuxのsend-prefix相当）。
  // 呼び出し側はこのkeydown自体をターミナル（ブラウザタブならページ）へ渡す
  | { kind: "sendPrefix" }
  // niwatermのキーバインドに該当しない、通常のターミナル入力
  | { kind: "passthrough" };

export interface KeybindResolver {
  handleKeydown(e: KeyboardEventLike): KeydownResult;
  /** prefix入力後、2打目キー待ちの状態かどうか（UIインジケータ表示用） */
  isAwaitingSecondKey(): boolean;
  /** repeat:trueなバインドの発火直後、prefix無しで連打できる窓が開いているかどうか（UIインジケータ表示用） */
  isRepeating(): boolean;
  /** 2打目キー待ち・リピート窓を強制的に解除する（ウィンドウのフォーカス喪失時などに使う） */
  reset(): void;
}

// ブラウザは修飾キー単体でもkeydownを発火する（例: Shiftだけ押すとe.key === "Shift"）。
// 2打目キー待ち中にこれを拾ってしまうと「shift+d」のような組み合わせの前半で
// 待ち状態がキャンセルされてしまうため、無視して待ち状態を維持する。
const MODIFIER_KEY_NAMES = new Set(["Shift", "Control", "Alt", "Meta"]);

// macOSのOptionキーは「修飾」ではなく「別の文字の入力」として扱われるため、Optionを押しながらの
// 英数字キーはe.keyが元の文字にならない（US配列でOption+N → "Dead"、Option+J → "∆"、
// Option+P → "π"等）。tmuxの`bind-key -n M-key`相当をmacOSでも書けるよう、Altを含む場合だけ
// 物理キー位置のe.code（KeyN/Digit1）から文字を復元する。英数字キーはJIS/US等の主要配列で
// 位置が共通なので配列差の影響を受けにくく、逆に記号キーは配列でずれるため対象にしない
// （記号のalt+バインドが要るようになったらここを見直す）。
const ALT_LETTER_CODE = /^Key([A-Z])$/;
const ALT_DIGIT_CODE = /^Digit([0-9])$/;

function altKeyBodyFromCode(code: string): string | null {
  const letter = ALT_LETTER_CODE.exec(code);
  if (letter?.[1]) return letter[1].toLowerCase();
  const digit = ALT_DIGIT_CODE.exec(code);
  if (digit?.[1]) return digit[1];
  return null;
}

// @niwaterm/configのKeyBindingString表記（"up"/"["/"]"等）にキー本体を正規化する。
// ブラケット・バッククォートのみcodeで判定する（Shiftで文字自体が変わる
// （例: ` → ~）ためe.keyでは判定できない。toggle-popupの既定"`"がこれに該当する）。
export function keyBodyFromEvent(e: KeyboardEventLike): string {
  if (e.code === "BracketRight") return "]";
  if (e.code === "BracketLeft") return "[";
  if (e.code === "Backquote") return "`";
  if (e.altKey) {
    const fromCode = altKeyBodyFromCode(e.code);
    if (fromCode !== null) return fromCode;
  }
  switch (e.key) {
    case "ArrowUp":
      return "up";
    case "ArrowDown":
      return "down";
    case "ArrowLeft":
      return "left";
    case "ArrowRight":
      return "right";
    default:
      return e.key.toLowerCase();
  }
}

// Shiftで入力する記号（US配列の`|`・`:`、JIS配列の`|`・`+`等）はShiftの効果がe.key自体に
// 既に表れている。Shiftフラグまで比較すると`"|"`のバインドが`shift+|`扱いになって一致しないため、
// 大文字小文字の無い1文字のe.keyに限り、Shift付きで一致しなければShift無しでも引き直す。
// どの記号にShiftが要るかは配列で変わるため、利用者にshift+の有無を書き分けさせない。
// e.codeから復元するキー（[ ] `・alt+英数字）はShiftでe.keyが変わる前提で扱っているので対象外
function shiftIsAbsorbedByKey(e: KeyboardEventLike): boolean {
  if (!e.shiftKey || e.key.length !== 1) return false;
  if (e.code === "BracketRight" || e.code === "BracketLeft" || e.code === "Backquote") return false;
  if (e.altKey && altKeyBodyFromCode(e.code) !== null) return false;
  return e.key.toLowerCase() === e.key.toUpperCase();
}

function keyboardEventToCanonicals(e: KeyboardEventLike): string[] {
  const toCanonical = (shift: boolean) =>
    canonicalizeParsed({
      cmd: e.metaKey,
      ctrl: e.ctrlKey,
      shift,
      alt: e.altKey,
      key: keyBodyFromEvent(e),
    });
  return shiftIsAbsorbedByKey(e)
    ? [toCanonical(true), toCanonical(false)]
    : [toCanonical(e.shiftKey)];
}

function keyboardEventToSecondKeyCanonicals(e: KeyboardEventLike): string[] {
  const toCanonical = (shift: boolean) =>
    canonicalizeSecondKey({ shift, alt: e.altKey, key: keyBodyFromEvent(e) });
  return shiftIsAbsorbedByKey(e)
    ? [toCanonical(true), toCanonical(false)]
    : [toCanonical(e.shiftKey)];
}

// コピーモードの表を引くためのキー本体。prefixの表と違い[ ] `をe.codeから復元しない。
// コピーモードの既定は{ }のようにShiftで打つ記号そのものを割り当てており、e.codeから"["へ寄せると
// 「shift+[」になって一致しなくなるため
function copyModeKeyBodyFromEvent(e: KeyboardEventLike): string {
  if (e.altKey) {
    const fromCode = altKeyBodyFromCode(e.code);
    if (fromCode !== null) return fromCode;
  }
  switch (e.key) {
    case "ArrowUp":
      return "up";
    case "ArrowDown":
      return "down";
    case "ArrowLeft":
      return "left";
    case "ArrowRight":
      return "right";
    case " ":
      return "space";
    default:
      return e.key.toLowerCase();
  }
}

/**
 * コピーモード中のkeydownを、bun側のコピーモードの表（@niwaterm/configのparseCopyModeKeySequenceで
 * 正規化済み）と突き合わせるcanonical表記の候補へ変換する。修飾キー単体のkeydownは空配列
 */
export function keyboardEventToCopyModeKeys(e: KeyboardEventLike): string[] {
  if (MODIFIER_KEY_NAMES.has(e.key)) return [];
  const toCanonical = (shift: boolean) =>
    canonicalizeParsed({
      cmd: e.metaKey,
      ctrl: e.ctrlKey,
      shift,
      alt: e.altKey,
      key: copyModeKeyBodyFromEvent(e),
    });
  const shiftAbsorbed =
    e.shiftKey &&
    e.key.length === 1 &&
    e.key.toLowerCase() === e.key.toUpperCase() &&
    !(e.altKey && altKeyBodyFromCode(e.code) !== null);
  return shiftAbsorbed ? [toCanonical(true), toCanonical(false)] : [toCanonical(e.shiftKey)];
}

/** コピーモードの検索文字列へ足せる1文字。ctrl/cmdを伴うキー・名前付きのキー（Enter等）はnull */
export function copyModeTextFromEvent(e: KeyboardEventLike): string | null {
  if (e.ctrlKey || e.metaKey) return null;
  return [...e.key].length === 1 ? e.key : null;
}

function lookup<T>(map: ReadonlyMap<string, T>, canonicals: string[]): T | undefined {
  for (const c of canonicals) {
    const entry = map.get(c);
    if (entry) return entry;
  }
  return undefined;
}

export function actionToTileCommand(action: KeybindAction): TileCommand {
  const sidebarViewId = parseShowSidebarViewAction(action);
  if (sidebarViewId !== null) return { type: "showSidebarView", viewId: sidebarViewId };
  // id部分を持たない`set-board-phase`はここではnullになり、ピッカーを開くcaseへ落ちる
  const boardPhase = parseSetBoardPhaseAction(action);
  if (boardPhase !== null) return { type: "setBoardPhase", phase: boardPhase };

  switch (action) {
    case "split-vertical":
      return { type: "split", orientation: "vertical" };
    case "split-horizontal":
      return { type: "split", orientation: "horizontal" };
    case "close-tile":
      return { type: "close" };
    case "focus-up":
      return { type: "focus", direction: "up" };
    case "focus-down":
      return { type: "focus", direction: "down" };
    case "focus-left":
      return { type: "focus", direction: "left" };
    case "focus-right":
      return { type: "focus", direction: "right" };
    case "resize-up":
      return { type: "resize", direction: "up" };
    case "resize-down":
      return { type: "resize", direction: "down" };
    case "resize-left":
      return { type: "resize", direction: "left" };
    case "resize-right":
      return { type: "resize", direction: "right" };
    case "toggle-zoom":
      return { type: "toggleZoom" };
    case "new-tab":
      return { type: "newTab" };
    case "new-browser-tab":
      return { type: "newBrowserTab" };
    case "new-custom-view-tab":
      return { type: "newCustomViewTab" };
    case "focus-url-bar":
      return { type: "focusUrlBar" };
    case "reload-browser-tab":
      return { type: "reloadBrowserTab", hard: false };
    case "hard-reload-browser-tab":
      return { type: "reloadBrowserTab", hard: true };
    case "next-tab":
      return { type: "cycleTab", delta: 1 };
    case "prev-tab":
      return { type: "cycleTab", delta: -1 };
    case "rename-tab":
      return { type: "renameTab" };
    case "restart-tab":
      return { type: "restartTab" };
    case "new-board":
      return { type: "newBoard" };
    case "close-board":
      return { type: "closeBoard" };
    case "next-board":
      return { type: "switchBoard", delta: 1 };
    case "prev-board":
      return { type: "switchBoard", delta: -1 };
    case "move-board-up":
      return { type: "moveBoard", delta: -1 };
    case "move-board-down":
      return { type: "moveBoard", delta: 1 };
    case "move-board-to-workspace":
      return { type: "moveBoardToWorkspace" };
    case "rename-board":
      return { type: "renameBoard" };
    case "set-board-worktree":
      return { type: "setBoardWorktree" };
    case "set-board-phase":
      return { type: "pickBoardPhase" };
    case "clear-board-phase":
      return { type: "clearBoardPhase" };
    case "clear-board-startup":
      return { type: "clearBoardStartup" };
    case "new-workspace":
      return { type: "newWorkspace" };
    case "rename-workspace":
      return { type: "renameWorkspace" };
    case "close-workspace":
      return { type: "closeWorkspace" };
    case "new-window":
      return { type: "newWindow" };
    case "close-window":
      return { type: "closeWindow" };
    case "next-workspace":
      return { type: "switchWorkspace", delta: 1 };
    case "prev-workspace":
      return { type: "switchWorkspace", delta: -1 };
    case "move-workspace-up":
      return { type: "moveWorkspace", delta: -1 };
    case "move-workspace-down":
      return { type: "moveWorkspace", delta: 1 };
    case "toggle-sidebar":
      return { type: "toggleSidebar" };
    case "next-sidebar-view":
      return { type: "cycleSidebarView", delta: 1 };
    case "prev-sidebar-view":
      return { type: "cycleSidebarView", delta: -1 };
    case "toggle-status-bar":
      return { type: "toggleStatusBar" };
    case "refresh-status-bar":
      return { type: "refreshStatusBar" };
    case "toggle-popup":
      return { type: "togglePopup" };
    case "promote-popup":
      return { type: "promotePopup" };
    case "jump-hint":
      return { type: "jumpHint" };
    case "copy-selection":
      return { type: "copySelection" };
    case "copy-mode":
      return { type: "copyMode" };
    case "paste-clipboard":
      return { type: "pasteClipboard" };
    case "scroll-page-up":
      return { type: "scrollPage", direction: "up" };
    case "scroll-page-down":
      return { type: "scrollPage", direction: "down" };
    case "scroll-to-top":
      return { type: "scrollToEdge", edge: "top" };
    case "scroll-to-bottom":
      return { type: "scrollToEdge", edge: "bottom" };
    case "jump-prompt-up":
      return { type: "jumpPrompt", direction: "up" };
    case "jump-prompt-down":
      return { type: "jumpPrompt", direction: "down" };
    case "command-palette":
      return { type: "commandPalette" };
    case "increase-font-size":
      return { type: "increaseFontSize" };
    case "decrease-font-size":
      return { type: "decreaseFontSize" };
    case "reset-font-size":
      return { type: "resetFontSize" };
    case "reload-config":
      return { type: "reloadConfig" };
    case "show-config":
      return { type: "showConfig" };
    case "open-remote-access":
      return { type: "openRemoteAccess" };
    case "close-remote-access":
      return { type: "closeRemoteAccess" };
    case "enable-server-autostart":
      return { type: "setServerAutostart", enabled: true };
    case "disable-server-autostart":
      return { type: "setServerAutostart", enabled: false };
    case "quit-app":
      return { type: "quitApp" };
    default: {
      // KEYBIND_ACTIONSへ足したアクションのcase書き忘れをコンパイル時に弾く。
      // 対象id付きのアクション（show-sidebar-view:<id>・set-board-phase:<id>）は先に
      // 処理済みで、ここに残る型もそれだけになる
      const exhaustive: ShowSidebarViewAction | SetBoardPhaseAction = action;
      throw new Error(`unknown keybind action: ${String(exhaustive)}`);
    }
  }
}

/** BindingTargetがcustom（niwa.keybindに渡した関数ハンドラ）ならcustom TileCommandへ、それ以外はactionToTileCommandへ委譲する */
export function bindingTargetToTileCommand(target: BindingTarget): TileCommand {
  if (isCustomBindingRef(target)) return { type: "custom", handlerId: target.id };
  return actionToTileCommand(target);
}

export interface CreateKeybindResolverOptions {
  /** テスト用の時刻注入。省略時はDate.now */
  now?: NowFn;
}

/**
 * tmuxのbind-key -r相当のリピート機構。repeat:trueなバインドが発火すると、以後repeatTimeoutMs以内は
 * 同じ2打目キーテーブル（compiled.bindings）をprefix無しで引ける（別のrepeatableキーへの切替も可）。
 * setTimeoutは使わず、次に来たkeydown時点でnow()と締切を比較するkeydown駆動の方式にする
 * （handleKeydownを純粋な同期関数のまま保つため）。
 */
export function createKeybindResolver(
  compiled: CompiledKeybindings,
  opts: CreateKeybindResolverOptions = {},
): KeybindResolver {
  const now = opts.now ?? Date.now;
  let awaitingSecondKey = false;
  let repeatDeadline: number | null = null;

  function matchesPrefix(e: KeyboardEventLike): boolean {
    if (compiled.prefix === null) return false;
    return keyboardEventToCanonicals(e).includes(canonicalizeParsed(compiled.prefix));
  }

  // 2打目キー待ちでない時、リピート窓が有効ならprefix無しで同じテーブルを引く。
  // 窓の外・未割当・repeat無しのエントリはrepeatDeadlineをクリアして通常フローへフォールスルーする
  function tryRepeat(e: KeyboardEventLike): KeydownResult | null {
    if (repeatDeadline === null) return null;
    if (MODIFIER_KEY_NAMES.has(e.key)) return null;
    if (now() > repeatDeadline) {
      repeatDeadline = null;
      return null;
    }
    const entry = lookup(compiled.bindings, keyboardEventToSecondKeyCanonicals(e));
    if (!entry || !entry.repeat) {
      repeatDeadline = null;
      return null;
    }
    repeatDeadline = now() + compiled.repeatTimeoutMs;
    return { kind: "command", command: bindingTargetToTileCommand(entry.target) };
  }

  function handleKeydown(e: KeyboardEventLike): KeydownResult {
    if (awaitingSecondKey) {
      if (MODIFIER_KEY_NAMES.has(e.key)) return { kind: "consumed" };
      awaitingSecondKey = false;
      if (matchesPrefix(e)) {
        repeatDeadline = null;
        return { kind: "sendPrefix" };
      }
      if (e.key === "Escape") {
        repeatDeadline = null;
        return { kind: "consumed" };
      }
      const entry = lookup(compiled.bindings, keyboardEventToSecondKeyCanonicals(e));
      if (!entry) {
        repeatDeadline = null;
        return { kind: "consumed" };
      }
      repeatDeadline = entry.repeat ? now() + compiled.repeatTimeoutMs : null;
      return { kind: "command", command: bindingTargetToTileCommand(entry.target) };
    }

    // prefixキー自体はリピート窓より優先する。2打目キーはshift/altしか見ないため、
    // prefix（例: ctrl+b）のkeydownをそのままcompiled.bindingsに引くとctrl修飾を無視して
    // 誤マッチしうる（例: bの2打目キーにrepeat:trueが設定されている場合）
    if (!MODIFIER_KEY_NAMES.has(e.key) && matchesPrefix(e)) {
      awaitingSecondKey = true;
      repeatDeadline = null;
      return { kind: "consumed" };
    }

    const repeated = tryRepeat(e);
    if (repeated) return repeated;

    // cmd/ctrl/altのいずれも伴わないキーはターミナルへの通常入力に予約されている
    if (e.metaKey || e.ctrlKey || e.altKey) {
      const entry = lookup(compiled.direct, keyboardEventToCanonicals(e));
      if (entry) return { kind: "command", command: bindingTargetToTileCommand(entry.target) };
    }

    return { kind: "passthrough" };
  }

  return {
    handleKeydown,
    isAwaitingSecondKey: () => awaitingSecondKey,
    isRepeating: () => repeatDeadline !== null && now() <= repeatDeadline,
    reset: () => {
      awaitingSecondKey = false;
      repeatDeadline = null;
    },
  };
}
