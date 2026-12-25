/**
 * ブラウザタブ・customViewのWebView内で押されたprefixキーをアプリへ転送する。
 * WebViewはアプリのUIとは別のネイティブビューなので、ページにフォーカスがある間のkeydownは
 * アプリへ届かず、niwatermのキーバインドが一切効かない。ページ読み込み後にこのスクリプトを
 * 流し込み、ページ内のcapture phaseでprefixと2打目を横取りして、nshのWebViewの
 * `window.nsh.postMessage`（`onMessage`へ`{"niwatermKey": ...}`のJSONが届く）でアプリへ渡す。
 *
 * あわせて、ページがフォーカスを取った・押されたことも知らせる。WebViewへのクリックはアプリのUIへ
 * 届かないので、知らせが無いとタイルのフォーカスが元のタイルに残ったまま、打った文字だけがページへ入る。
 *
 * ページで既定動作を止めるかはkeydownの中で即決する必要があり、アプリへ問い合わせる往復は
 * 待てない。そのため2打目キー待ちの状態はページ側でも持つ。待ち中にもう一度prefixが来たら
 * 横取りせずページへ通す（tmuxのsend-prefix相当）。合成イベントではなく本物のkeydownが
 * ページへ届くので、isTrustedを見るWebアプリでも効く。
 */
import type { ParsedKeyBinding } from "@niwaterm/config";
import type { KeyboardEventLike } from "./tile-keybindings";

/** ページからアプリへ送るメッセージ。JSONの`niwatermKey`キーに載せる */
export type BrowserKeyForwardMessage =
  | { kind: "keydown"; event: KeyboardEventLike }
  // ページがフォーカスを失った。2打目キー待ちのままアプリへ戻ると、次の打鍵が
  // 2打目として食われるため、アプリ側の待ち状態も解除させる
  | { kind: "reset" }
  // ページがフォーカスを取った、またはページが押された。ページのタブのタイルへフォーカスを移させる。
  // 押されたことも送るのは、ページがフォーカスを持ったままアプリ側（CLIなど）でタイルが移った後の
  // クリックではfocusが起きないため
  | { kind: "focus" };

/**
 * ページにキー転送のリスナを入れる。既に入っていればprefixだけ差し替える
 * （設定のホットリロードでprefixが変わったとき、リスナを二重に登録しないため）。
 * prefixがnullならprefix機能が無効なので、何も横取りしない
 */
export function buildBrowserKeyForwardScript(prefix: ParsedKeyBinding | null): string {
  return `(() => {
    const __prefix = ${JSON.stringify(prefix)};
    const __state = window.__niwatermKeyForward;
    if (__state) {
      __state.prefix = __prefix;
      __state.armed = false;
      return;
    }
    const state = { prefix: __prefix, armed: false };
    window.__niwatermKeyForward = state;
    const post = (message) => {
      if (window.nsh && window.nsh.postMessage) {
        window.nsh.postMessage(JSON.stringify({ niwatermKey: message }));
      }
    };
    ${PAGE_MATCHER_SOURCE}
    const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta"]);
    const forward = (e) => post({
      kind: "keydown",
      event: {
        key: e.key, code: e.code,
        metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey,
      },
    });
    const swallow = (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", (e) => {
      if (!state.prefix) return;
      if (e.isComposing || (e.keyCode === 229 && !e.altKey)) return;
      if (MODIFIERS.has(e.key)) return;
      const isPrefix = matchesPrefix(state.prefix, e);
      if (state.armed) {
        state.armed = false;
        forward(e);
        if (!isPrefix) swallow(e);
        return;
      }
      if (!isPrefix) return;
      state.armed = true;
      forward(e);
      swallow(e);
    }, true);
    window.addEventListener("focus", () => post({ kind: "focus" }));
    window.addEventListener("pointerdown", () => post({ kind: "focus" }), true);
    window.addEventListener("blur", () => {
      if (!state.armed) return;
      state.armed = false;
      post({ kind: "reset" });
    });
  })();`;
}

/**
 * ページ内でprefixとkeydownを突き合わせる関数のソース。tile-keybindings.tsの
 * keyBodyFromEvent・shiftIsAbsorbedByKeyと同じ判定を、ページへ流し込めるよう自己完結した形で持つ
 * （関数をtoStringで渡すと、バンドラが内側の参照を改名したときに壊れるため文字列で書く）。
 * 判定がずれていないかはbrowser-key-forward.test.tsで両者を突き合わせて確かめる
 */
const PAGE_MATCHER_SOURCE = `
    const altBodyFromCode = (code) => {
      const letter = /^Key([A-Z])$/.exec(code);
      if (letter) return letter[1].toLowerCase();
      const digit = /^Digit([0-9])$/.exec(code);
      if (digit) return digit[1];
      return null;
    };
    const keyBody = (e) => {
      if (e.code === "BracketRight") return "]";
      if (e.code === "BracketLeft") return "[";
      if (e.code === "Backquote") return "\`";
      if (e.altKey) {
        const fromCode = altBodyFromCode(e.code);
        if (fromCode !== null) return fromCode;
      }
      switch (e.key) {
        case "ArrowUp": return "up";
        case "ArrowDown": return "down";
        case "ArrowLeft": return "left";
        case "ArrowRight": return "right";
        default: return e.key.toLowerCase();
      }
    };
    const shiftAbsorbed = (e) => {
      if (!e.shiftKey || e.key.length !== 1) return false;
      if (e.code === "BracketRight" || e.code === "BracketLeft" || e.code === "Backquote") return false;
      if (e.altKey && altBodyFromCode(e.code) !== null) return false;
      return e.key.toLowerCase() === e.key.toUpperCase();
    };
    const matchesPrefix = (p, e) => {
      if (p.cmd !== e.metaKey || p.ctrl !== e.ctrlKey || p.alt !== e.altKey) return false;
      if (p.key !== keyBody(e)) return false;
      return p.shift === e.shiftKey || (shiftAbsorbed(e) && !p.shift);
    };`;

function isKeyboardEventLike(value: unknown): value is KeyboardEventLike {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<Record<keyof KeyboardEventLike, unknown>>;
  return (
    typeof v.key === "string" &&
    typeof v.code === "string" &&
    typeof v.metaKey === "boolean" &&
    typeof v.ctrlKey === "boolean" &&
    typeof v.altKey === "boolean" &&
    typeof v.shiftKey === "boolean"
  );
}

/** WebViewから届いたメッセージがキー転送のものならそれを返す。それ以外はnull */
export function parseBrowserKeyForwardMessage(detail: unknown): BrowserKeyForwardMessage | null {
  // nshのonMessageはJSON文字列で渡すが、パース済みのオブジェクトも受け付けておく
  let parsed: unknown = detail;
  if (typeof detail === "string") {
    try {
      parsed = JSON.parse(detail);
    } catch {
      return null;
    }
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const message = (parsed as { niwatermKey?: unknown }).niwatermKey;
  if (typeof message !== "object" || message === null) return null;
  const m = message as { kind?: unknown; event?: unknown };
  if (m.kind === "reset") return { kind: "reset" };
  if (m.kind === "focus") return { kind: "focus" };
  if (m.kind === "keydown" && isKeyboardEventLike(m.event)) {
    const { key, code, metaKey, ctrlKey, altKey, shiftKey } = m.event;
    return { kind: "keydown", event: { key, code, metaKey, ctrlKey, altKey, shiftKey } };
  }
  return null;
}
