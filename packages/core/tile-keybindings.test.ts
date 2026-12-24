import { describe, expect, test } from "./testing";
import {
  compileKeybindings,
  defaultKeybindings,
  defaultWindowsKeybindings,
} from "@niwaterm/config";
import {
  actionToTileCommand,
  copyModeTextFromEvent,
  createKeybindResolver,
  keyboardEventToCopyModeKeys,
  type KeydownResult,
} from "./tile-keybindings";

function key(
  k: string,
  opts: {
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    code?: string;
  } = {},
): Parameters<ReturnType<typeof createKeybindResolver>["handleKeydown"]>[0] {
  return {
    key: k,
    code: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...opts,
  };
}

const prefix = () => key("b", { ctrlKey: true });

describe("createKeybindResolver（デフォルトキーバインド・prefix方式）", () => {
  test("prefix(Ctrl+B)はconsumedを返し、2打目キー待ち状態に入る", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    expect(resolver.isAwaitingSecondKey()).toBe(false);
    const result = resolver.handleKeydown(prefix());
    expect(result).toEqual<KeydownResult>({ kind: "consumed" });
    expect(resolver.isAwaitingSecondKey()).toBe(true);
  });

  test("prefix -> d で垂直分割、待ち状態は解除される", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resolver.handleKeydown(prefix());
    const result = resolver.handleKeydown(key("d"));
    expect(result).toEqual({
      kind: "command",
      command: { type: "split", orientation: "vertical" },
    });
    expect(resolver.isAwaitingSecondKey()).toBe(false);
  });

  test("prefix -> Shift+D で水平分割", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resolver.handleKeydown(prefix());
    const result = resolver.handleKeydown(key("D", { shiftKey: true }));
    expect(result).toEqual({
      kind: "command",
      command: { type: "split", orientation: "horizontal" },
    });
  });

  test("prefix -> w でタイルを閉じる", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("w"))).toEqual({
      kind: "command",
      command: { type: "close" },
    });
  });

  test("prefix -> z でタイルのズーム表示を切り替える（tmuxのbind-key z resize-pane -Zを踏襲）", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("z"))).toEqual({
      kind: "command",
      command: { type: "toggleZoom" },
    });
  });

  test.each([
    ["ArrowUp", "up"],
    ["ArrowDown", "down"],
    ["ArrowLeft", "left"],
    ["ArrowRight", "right"],
  ] as const)("prefix -> %s でフォーカス移動(%s)", (arrow, direction) => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key(arrow))).toEqual({
      kind: "command",
      command: { type: "focus", direction },
    });
  });

  test("prefix -> c で新規Board作成", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("c"))).toEqual({
      kind: "command",
      command: { type: "newBoard" },
    });
  });

  test("prefix -> t で新規タブ作成", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("t"))).toEqual({
      kind: "command",
      command: { type: "newTab" },
    });
  });

  test("prefix -> Shift+T でブラウザタブ新規作成", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("T", { shiftKey: true }))).toEqual({
      kind: "command",
      command: { type: "newBrowserTab" },
    });
  });

  test("prefix -> n / p でタブ切替", () => {
    const nextResolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    nextResolver.handleKeydown(prefix());
    expect(nextResolver.handleKeydown(key("n"))).toEqual({
      kind: "command",
      command: { type: "cycleTab", delta: 1 },
    });

    const prevResolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    prevResolver.handleKeydown(prefix());
    expect(prevResolver.handleKeydown(key("p"))).toEqual({
      kind: "command",
      command: { type: "cycleTab", delta: -1 },
    });
  });

  test("prefix -> Shift+N でワークスペース新規作成", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("N", { shiftKey: true }))).toEqual({
      kind: "command",
      command: { type: "newWorkspace" },
    });
  });

  test("prefix -> ] / [ でワークスペース切替", () => {
    const nextResolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    nextResolver.handleKeydown(prefix());
    expect(nextResolver.handleKeydown(key("]", { code: "BracketRight" }))).toEqual({
      kind: "command",
      command: { type: "switchWorkspace", delta: 1 },
    });

    const prevResolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    prevResolver.handleKeydown(prefix());
    expect(prevResolver.handleKeydown(key("[", { code: "BracketLeft" }))).toEqual({
      kind: "command",
      command: { type: "switchWorkspace", delta: -1 },
    });
  });

  test("macOSのOption+英数字（e.keyが別文字になる）でもdirectバインドが発火する", () => {
    const resolver = createKeybindResolver(
      compileKeybindings({
        prefix: "ctrl+b",
        direct: { "alt+n": "next-board", "alt+1": "toggle-zoom" },
      }),
    );
    // US配列のOption+Nはe.key === "Dead"（デッドキー）、Option+1は"¡"になる
    expect(resolver.handleKeydown(key("Dead", { altKey: true, code: "KeyN" }))).toEqual({
      kind: "command",
      command: { type: "switchBoard", delta: 1 },
    });
    expect(resolver.handleKeydown(key("\u00a1", { altKey: true, code: "Digit1" }))).toEqual({
      kind: "command",
      command: { type: "toggleZoom" },
    });
  });

  test("Alt無しのkeydownはcodeへフォールバックしない（通常のe.key判定のまま）", () => {
    const resolver = createKeybindResolver(
      compileKeybindings({ prefix: "ctrl+b", direct: { "alt+n": "next-board" } }),
    );
    expect(resolver.handleKeydown(key("Dead", { code: "KeyN" }))).toEqual({ kind: "passthrough" });
  });

  test("next-board / prev-board はBoard切替コマンドへ変換される", () => {
    expect(actionToTileCommand("next-board")).toEqual({ type: "switchBoard", delta: 1 });
    expect(actionToTileCommand("prev-board")).toEqual({ type: "switchBoard", delta: -1 });
  });

  test("new-window は新しいOSウィンドウを開くコマンドへ変換される", () => {
    expect(actionToTileCommand("new-window")).toEqual({ type: "newWindow" });
  });

  test("focus-url-bar はURL欄へのフォーカスコマンドへ変換される", () => {
    expect(actionToTileCommand("focus-url-bar")).toEqual({ type: "focusUrlBar" });
  });

  test("reload-browser-tab・hard-reload-browser-tab はブラウザタブの再読み込みコマンドへ変換される", () => {
    expect(actionToTileCommand("reload-browser-tab")).toEqual({
      type: "reloadBrowserTab",
      hard: false,
    });
    expect(actionToTileCommand("hard-reload-browser-tab")).toEqual({
      type: "reloadBrowserTab",
      hard: true,
    });
  });

  test("move-board-* は並び替え・別ワークスペースへの移動コマンドへ変換される", () => {
    expect(actionToTileCommand("move-board-up")).toEqual({ type: "moveBoard", delta: -1 });
    expect(actionToTileCommand("move-board-down")).toEqual({ type: "moveBoard", delta: 1 });
    expect(actionToTileCommand("move-board-to-workspace")).toEqual({
      type: "moveBoardToWorkspace",
    });
  });

  test("prefix -> , でBoard名変更", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key(","))).toEqual({
      kind: "command",
      command: { type: "renameBoard" },
    });
  });

  test("prefix -> r でタブ名変更", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("r"))).toEqual({
      kind: "command",
      command: { type: "renameTab" },
    });
  });

  test("prefix -> b でサイドバートグル", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("b"))).toEqual({
      kind: "command",
      command: { type: "toggleSidebar" },
    });
  });

  test("prefix -> Shift+B でサイドバーのビュー切替", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("B", { shiftKey: true }))).toEqual({
      kind: "command",
      command: { type: "cycleSidebarView", delta: 1 },
    });
  });

  test("next/prev-sidebar-view は向き付きのビュー切替コマンドへ変換される", () => {
    expect(actionToTileCommand("next-sidebar-view")).toEqual({
      type: "cycleSidebarView",
      delta: 1,
    });
    expect(actionToTileCommand("prev-sidebar-view")).toEqual({
      type: "cycleSidebarView",
      delta: -1,
    });
  });

  test("show-sidebar-view:<id> は対象id付きのビュー表示コマンドへ変換される", () => {
    expect(actionToTileCommand("show-sidebar-view:notes")).toEqual({
      type: "showSidebarView",
      viewId: "notes",
    });
    expect(actionToTileCommand("show-sidebar-view:workspaces")).toEqual({
      type: "showSidebarView",
      viewId: "workspaces",
    });
  });

  test("set-board-phase:<id> は対象id付きのフェーズ設定コマンドへ変換される", () => {
    expect(actionToTileCommand("set-board-phase:review")).toEqual({
      type: "setBoardPhase",
      phase: "review",
    });
    expect(actionToTileCommand("clear-board-phase")).toEqual({ type: "clearBoardPhase" });
  });

  test("id部分の無いset-board-phaseは候補を選ぶピッカーのコマンドへ変換される", () => {
    expect(actionToTileCommand("set-board-phase")).toEqual({ type: "pickBoardPhase" });
  });

  test("prefix -> ` でポップアップトグル", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("`", { code: "Backquote" }))).toEqual({
      kind: "command",
      command: { type: "togglePopup" },
    });
  });

  test("Shiftで入力する記号は、shift+無しで書いたバインドに一致する", () => {
    const custom = compileKeybindings({
      prefix: "ctrl+b",
      bindings: { "|": "split-vertical", ":": "command-palette" },
    });
    const resolver = createKeybindResolver(custom);
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("|", { shiftKey: true, code: "Backslash" }))).toEqual({
      kind: "command",
      command: { type: "split", orientation: "vertical" },
    });
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key(":", { shiftKey: true, code: "Semicolon" }))).toEqual({
      kind: "command",
      command: { type: "commandPalette" },
    });
  });

  test("記号にshift+付きのバインドがあればそちらを優先する", () => {
    const custom = compileKeybindings({
      prefix: "ctrl+b",
      bindings: { "|": "split-vertical", "shift+|": "split-horizontal" },
    });
    const resolver = createKeybindResolver(custom);
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("|", { shiftKey: true }))).toEqual({
      kind: "command",
      command: { type: "split", orientation: "horizontal" },
    });
  });

  test("英字のShiftは無視しない（shift+dとdを区別する）", () => {
    const custom = compileKeybindings({ prefix: "ctrl+b", bindings: { d: "split-vertical" } });
    const resolver = createKeybindResolver(custom);
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("D", { shiftKey: true }))).toEqual({ kind: "consumed" });
  });

  test("directバインドでもShiftで入力する記号はshift+無しの表記に一致する", () => {
    const custom = compileKeybindings({ direct: { "cmd+|": "split-vertical" } });
    const resolver = createKeybindResolver(custom);
    expect(resolver.handleKeydown(key("|", { metaKey: true, shiftKey: true }))).toEqual({
      kind: "command",
      command: { type: "split", orientation: "vertical" },
    });
  });

  test("prefix -> PageUp/PageDown でページ単位スクロール", () => {
    const upResolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    upResolver.handleKeydown(prefix());
    expect(upResolver.handleKeydown(key("PageUp"))).toEqual({
      kind: "command",
      command: { type: "scrollPage", direction: "up" },
    });

    const downResolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    downResolver.handleKeydown(prefix());
    expect(downResolver.handleKeydown(key("PageDown"))).toEqual({
      kind: "command",
      command: { type: "scrollPage", direction: "down" },
    });
  });

  test("prefix -> Home/End でスクロールバック先頭/最新行へ", () => {
    const homeResolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    homeResolver.handleKeydown(prefix());
    expect(homeResolver.handleKeydown(key("Home"))).toEqual({
      kind: "command",
      command: { type: "scrollToEdge", edge: "top" },
    });

    const endResolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    endResolver.handleKeydown(prefix());
    expect(endResolver.handleKeydown(key("End"))).toEqual({
      kind: "command",
      command: { type: "scrollToEdge", edge: "bottom" },
    });
  });

  test("prefix -> Shift+Up/Shift+Down で前後のプロンプトへ", () => {
    const upResolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    upResolver.handleKeydown(prefix());
    expect(upResolver.handleKeydown(key("ArrowUp", { shiftKey: true }))).toEqual({
      kind: "command",
      command: { type: "jumpPrompt", direction: "up" },
    });

    const downResolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    downResolver.handleKeydown(prefix());
    expect(downResolver.handleKeydown(key("ArrowDown", { shiftKey: true }))).toEqual({
      kind: "command",
      command: { type: "jumpPrompt", direction: "down" },
    });
  });

  test("prefix -> =/-/0 でフォントサイズ拡大/縮小/リセット", () => {
    const increaseResolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    increaseResolver.handleKeydown(prefix());
    expect(increaseResolver.handleKeydown(key("="))).toEqual({
      kind: "command",
      command: { type: "increaseFontSize" },
    });

    const decreaseResolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    decreaseResolver.handleKeydown(prefix());
    expect(decreaseResolver.handleKeydown(key("-"))).toEqual({
      kind: "command",
      command: { type: "decreaseFontSize" },
    });

    const resetResolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resetResolver.handleKeydown(prefix());
    expect(resetResolver.handleKeydown(key("0"))).toEqual({
      kind: "command",
      command: { type: "resetFontSize" },
    });
  });

  test("prefix -> 未割り当てキーはconsumedでキャンセルされる（PTYには送らない）", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("q"))).toEqual({ kind: "consumed" });
    expect(resolver.isAwaitingSecondKey()).toBe(false);
  });

  test("prefix -> Escape でキャンセルされる", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("Escape"))).toEqual({ kind: "consumed" });
    expect(resolver.isAwaitingSecondKey()).toBe(false);
  });

  test("prefixを2回押すとsendPrefixになり、同じキー本体の2打目バインド（b）より優先される", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(prefix())).toEqual({ kind: "sendPrefix" });
    expect(resolver.isAwaitingSecondKey()).toBe(false);
    // ctrlを伴わない2打目のbは従来どおりtoggle-sidebar
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("b"))).toEqual({
      kind: "command",
      command: { type: "toggleSidebar" },
    });
  });

  test("prefix待ち中の修飾キー単体（Shift等）は無視され、待ち状態が維持される", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("Shift", { shiftKey: true }))).toEqual({ kind: "consumed" });
    expect(resolver.isAwaitingSecondKey()).toBe(true);
    // Shift単体の後にDが来て初めてShift+Dのシーケンスとして解決される
    expect(resolver.handleKeydown(key("D", { shiftKey: true }))).toEqual({
      kind: "command",
      command: { type: "split", orientation: "horizontal" },
    });
  });

  test("prefixキーを押していない通常のキーはpassthrough（ターミナル入力に委ねる）", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    expect(resolver.handleKeydown(key("d"))).toEqual({ kind: "passthrough" });
    expect(resolver.handleKeydown(key("d", { metaKey: true }))).toEqual({ kind: "passthrough" });
    expect(resolver.handleKeydown(key("ArrowUp"))).toEqual({ kind: "passthrough" });
  });

  test("reset()で2打目キー待ち状態を強制解除できる", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    resolver.handleKeydown(prefix());
    expect(resolver.isAwaitingSecondKey()).toBe(true);
    resolver.reset();
    expect(resolver.isAwaitingSecondKey()).toBe(false);
    // リセット後のdは2打目キーとしてではなく通常入力として扱われる
    expect(resolver.handleKeydown(key("d"))).toEqual({ kind: "passthrough" });
  });

  test("new-custom-view-tabはデフォルトでは何もキーに割り当てられていない（customView未設定時は無意味なため）", () => {
    const customCompiled = compileKeybindings({
      prefix: "ctrl+b",
      bindings: { "shift+u": "new-custom-view-tab" },
    });
    const resolver = createKeybindResolver(customCompiled);
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("U", { shiftKey: true }))).toEqual({
      kind: "command",
      command: { type: "newCustomViewTab" },
    });
  });
});

describe("createKeybindResolver（direct: 即時発火ショートカット）", () => {
  test("Windows既定: Ctrl+Shift+C -> 選択テキストをコピー（prefix不要で即時発火）", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultWindowsKeybindings));
    expect(resolver.handleKeydown(key("C", { ctrlKey: true, shiftKey: true }))).toEqual({
      kind: "command",
      command: { type: "copySelection" },
    });
  });

  test("Windows既定: Ctrl+Shift+V -> クリップボードから貼り付け", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultWindowsKeybindings));
    expect(resolver.handleKeydown(key("V", { ctrlKey: true, shiftKey: true }))).toEqual({
      kind: "command",
      command: { type: "pasteClipboard" },
    });
  });

  test("macOS既定にはdirectショートカットが無い（ApplicationMenu経由でCmd+C/Vが機能するため）", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    expect(resolver.handleKeydown(key("c", { ctrlKey: true, shiftKey: true }))).toEqual({
      kind: "passthrough",
    });
  });

  test("Ctrl+C単体はターミナルの制御文字なのでpassthrough", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultWindowsKeybindings));
    expect(resolver.handleKeydown(key("c", { ctrlKey: true }))).toEqual({ kind: "passthrough" });
  });

  test("altキー単独のdirectも即時発火する（tmuxのbind-key -n M-key相当）", () => {
    const custom = compileKeybindings({ direct: { "alt+h": "focus-left" } });
    const resolver = createKeybindResolver(custom);
    expect(resolver.handleKeydown(key("h", { altKey: true }))).toEqual({
      kind: "command",
      command: { type: "focus", direction: "left" },
    });
  });
});

describe("createKeybindResolver（カスタムprefix・カスタムbindings）", () => {
  test("prefixキーを変更できる", () => {
    const custom = compileKeybindings({ prefix: "cmd+j", bindings: { d: "close-tile" } });
    const resolver = createKeybindResolver(custom);
    expect(resolver.handleKeydown(key("j", { metaKey: true }))).toEqual({ kind: "consumed" });
    expect(resolver.handleKeydown(key("d"))).toEqual({
      kind: "command",
      command: { type: "close" },
    });
  });

  test("設定で上書きした2打目キーは新しいアクションに切り替わる", () => {
    const custom = compileKeybindings({ prefix: "ctrl+b", bindings: { d: "close-tile" } });
    const resolver = createKeybindResolver(custom);
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("d"))).toEqual({
      kind: "command",
      command: { type: "close" },
    });
  });

  test("マージされていない単独テーブルでは他のキーはconsumed（未割当）になる", () => {
    const custom = compileKeybindings({ prefix: "ctrl+b", bindings: { d: "close-tile" } });
    const resolver = createKeybindResolver(custom);
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("w"))).toEqual({ kind: "consumed" });
  });

  test("restart-tabはデフォルトバインド無しのため、ユーザー設定で割り当てて初めて発火する", () => {
    const custom = compileKeybindings({ prefix: "ctrl+b", bindings: { r: "restart-tab" } });
    const resolver = createKeybindResolver(custom);
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("r"))).toEqual({
      kind: "command",
      command: { type: "restartTab" },
    });
  });

  test("reload-configはデフォルトバインド無しのため、ユーザー設定で割り当てて初めて発火する", () => {
    const custom = compileKeybindings({ prefix: "ctrl+b", bindings: { r: "reload-config" } });
    const resolver = createKeybindResolver(custom);
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("r"))).toEqual({
      kind: "command",
      command: { type: "reloadConfig" },
    });
  });
});

describe("createKeybindResolver（niwa.keybindの関数ハンドラ = custom BindingTarget）", () => {
  test("bindingsのcustom BindingTargetはcustom TileCommandになる", () => {
    const custom = compileKeybindings({
      prefix: "ctrl+b",
      bindings: { m: { kind: "custom", id: "handler-0" } },
    });
    const resolver = createKeybindResolver(custom);
    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("m"))).toEqual({
      kind: "command",
      command: { type: "custom", handlerId: "handler-0" },
    });
  });

  test("directのcustom BindingTargetもcustom TileCommandになる", () => {
    const custom = compileKeybindings({
      direct: { "cmd+shift+g": { kind: "custom", id: "handler-1" } },
    });
    const resolver = createKeybindResolver(custom);
    expect(resolver.handleKeydown(key("g", { metaKey: true, shiftKey: true }))).toEqual({
      kind: "command",
      command: { type: "custom", handlerId: "handler-1" },
    });
  });
});

describe("createKeybindResolver（repeat機構: tmuxのbind-key -r相当）", () => {
  function createClock(start = 0) {
    let t = start;
    return { now: () => t, advance: (ms: number) => (t += ms) };
  }

  test("prefix -> h（repeat:true）発火後、窓内ならprefix無しで連打できる", () => {
    const clock = createClock();
    const compiled = compileKeybindings({
      prefix: "ctrl+b",
      bindings: { h: { target: "resize-left", repeat: true } },
      repeatTimeoutMs: 500,
    });
    const resolver = createKeybindResolver(compiled, { now: clock.now });

    resolver.handleKeydown(prefix());
    expect(resolver.handleKeydown(key("h"))).toEqual({
      kind: "command",
      command: { type: "resize", direction: "left" },
    });
    expect(resolver.isRepeating()).toBe(true);

    // prefix無しでhを連打できる
    clock.advance(100);
    expect(resolver.handleKeydown(key("h"))).toEqual({
      kind: "command",
      command: { type: "resize", direction: "left" },
    });
  });

  test("repeatTimeoutMsを超えるとprefix無しの入力はpassthroughに戻る", () => {
    const clock = createClock();
    const compiled = compileKeybindings({
      prefix: "ctrl+b",
      bindings: { h: { target: "resize-left", repeat: true } },
      repeatTimeoutMs: 500,
    });
    const resolver = createKeybindResolver(compiled, { now: clock.now });

    resolver.handleKeydown(prefix());
    resolver.handleKeydown(key("h"));

    clock.advance(501);
    expect(resolver.handleKeydown(key("h"))).toEqual({ kind: "passthrough" });
    expect(resolver.isRepeating()).toBe(false);
  });

  test("repeat:trueでないバインドは1回発火したらリピート窓に入らない", () => {
    const clock = createClock();
    const compiled = compileKeybindings(defaultKeybindings);
    const resolver = createKeybindResolver(compiled, { now: clock.now });

    resolver.handleKeydown(prefix());
    resolver.handleKeydown(key("d")); // split-vertical（repeat未指定）
    expect(resolver.isRepeating()).toBe(false);

    // prefix無しでdを押しても通常のターミナル入力として扱われる
    expect(resolver.handleKeydown(key("d"))).toEqual({ kind: "passthrough" });
  });

  test("リピート窓中に別のrepeatableキーへ切り替えても発火し続ける（tmuxのH/J/K/L相当）", () => {
    const clock = createClock();
    const compiled = compileKeybindings({
      prefix: "ctrl+b",
      bindings: {
        h: { target: "resize-left", repeat: true },
        l: { target: "resize-right", repeat: true },
      },
      repeatTimeoutMs: 500,
    });
    const resolver = createKeybindResolver(compiled, { now: clock.now });

    resolver.handleKeydown(prefix());
    resolver.handleKeydown(key("h"));
    clock.advance(100);
    expect(resolver.handleKeydown(key("l"))).toEqual({
      kind: "command",
      command: { type: "resize", direction: "right" },
    });
  });

  test("リピート窓中に未割当キーを押すと窓がキャンセルされる", () => {
    const clock = createClock();
    const compiled = compileKeybindings({
      prefix: "ctrl+b",
      bindings: { h: { target: "resize-left", repeat: true } },
      repeatTimeoutMs: 500,
    });
    const resolver = createKeybindResolver(compiled, { now: clock.now });

    resolver.handleKeydown(prefix());
    resolver.handleKeydown(key("h"));
    expect(resolver.handleKeydown(key("z"))).toEqual({ kind: "passthrough" });
    expect(resolver.isRepeating()).toBe(false);

    // 窓が閉じた後はhもprefixが再度必要
    expect(resolver.handleKeydown(key("h"))).toEqual({ kind: "passthrough" });
  });

  test("リピート窓中に新規prefix入力があれば、リピートではなく2打目キー待ちとして扱われる", () => {
    const clock = createClock();
    const compiled = compileKeybindings({
      prefix: "ctrl+b",
      bindings: { h: { target: "resize-left", repeat: true } },
      repeatTimeoutMs: 500,
    });
    const resolver = createKeybindResolver(compiled, { now: clock.now });

    resolver.handleKeydown(prefix());
    resolver.handleKeydown(key("h"));
    expect(resolver.isRepeating()).toBe(true);

    expect(resolver.handleKeydown(prefix())).toEqual({ kind: "consumed" });
    expect(resolver.isAwaitingSecondKey()).toBe(true);
    expect(resolver.isRepeating()).toBe(false);
  });

  test("修飾キー単体（Shift等）はリピート窓を破棄しない", () => {
    const clock = createClock();
    const compiled = compileKeybindings({
      prefix: "ctrl+b",
      bindings: { h: { target: "resize-left", repeat: true } },
      repeatTimeoutMs: 500,
    });
    const resolver = createKeybindResolver(compiled, { now: clock.now });

    resolver.handleKeydown(prefix());
    resolver.handleKeydown(key("h"));
    resolver.handleKeydown(key("Shift", { shiftKey: true }));
    expect(resolver.isRepeating()).toBe(true);
  });

  test("reset()でリピート窓も強制解除される", () => {
    const clock = createClock();
    const compiled = compileKeybindings({
      prefix: "ctrl+b",
      bindings: { h: { target: "resize-left", repeat: true } },
      repeatTimeoutMs: 500,
    });
    const resolver = createKeybindResolver(compiled, { now: clock.now });

    resolver.handleKeydown(prefix());
    resolver.handleKeydown(key("h"));
    expect(resolver.isRepeating()).toBe(true);

    resolver.reset();
    expect(resolver.isRepeating()).toBe(false);
    expect(resolver.handleKeydown(key("h"))).toEqual({ kind: "passthrough" });
  });

  test("isRepeatingはリピート窓が開いていない間は常にfalse", () => {
    const resolver = createKeybindResolver(compileKeybindings(defaultKeybindings));
    expect(resolver.isRepeating()).toBe(false);
    resolver.handleKeydown(prefix());
    expect(resolver.isRepeating()).toBe(false);
  });
});

describe("keyboardEventToCopyModeKeys", () => {
  const ev = (
    k: string,
    opts: { code?: string; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean } = {},
  ) => ({
    key: k,
    code: opts.code ?? "",
    metaKey: false,
    ctrlKey: opts.ctrlKey ?? false,
    altKey: opts.altKey ?? false,
    shiftKey: opts.shiftKey ?? false,
  });

  test("英大文字はshift+英小文字になる", () => {
    expect(keyboardEventToCopyModeKeys(ev("G", { shiftKey: true }))).toEqual(["0010:g"]);
  });

  test("Shiftで打つ記号はe.codeに寄せず、shift付きと無しの両方を候補にする", () => {
    expect(keyboardEventToCopyModeKeys(ev("{", { code: "BracketLeft", shiftKey: true }))).toEqual([
      "0010:{",
      "0000:{",
    ]);
  });

  test("ctrl付き・名前付きのキー・空白を正規化する", () => {
    expect(keyboardEventToCopyModeKeys(ev("[", { code: "BracketLeft", ctrlKey: true }))).toEqual([
      "0100:[",
    ]);
    expect(keyboardEventToCopyModeKeys(ev("ArrowDown"))).toEqual(["0000:down"]);
    expect(keyboardEventToCopyModeKeys(ev("Escape"))).toEqual(["0000:escape"]);
    expect(keyboardEventToCopyModeKeys(ev(" "))).toEqual(["0000:space"]);
  });

  test("修飾キー単体は空配列", () => {
    expect(keyboardEventToCopyModeKeys(ev("Shift", { shiftKey: true }))).toEqual([]);
  });

  test("検索文字列へ足せるのはctrl/cmdを伴わない1文字だけ", () => {
    expect(copyModeTextFromEvent(ev("a"))).toBe("a");
    expect(copyModeTextFromEvent(ev("u", { ctrlKey: true }))).toBeNull();
    expect(copyModeTextFromEvent(ev("Enter"))).toBeNull();
  });
});
