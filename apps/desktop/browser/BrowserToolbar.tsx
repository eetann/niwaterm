// ブラウザタブの上の、戻る・進む・再読み込みのボタンとURL欄。再読み込みはShiftを押しながらでスーパーリロードになる。

import { signal, untracked, View, type ViewRef } from "nsh";
import { Input } from "nsh/base";
import { normalizeUrl } from "../../../packages/core/normalize-url";
import type { TabId } from "../../../packages/core/tile-layout";
import { Hint, ICON_BUTTON_CLASS } from "../ui/hint";
import { Icon, lucideIcon } from "../ui/icons";
import { INPUT_SELECTION } from "../ui/input-selection";

const ARROW_LEFT = lucideIcon("arrow-left") ?? [];
const ARROW_RIGHT = lucideIcon("arrow-right") ?? [];
const ROTATE_CW = lucideIcon("rotate-cw") ?? [];

/** URL欄。キーバインドのfocus-url-barがタブのidから引いてフォーカスする */
const urlInputs = new Map<TabId, ViewRef>();

/** タブ`tabId`のURL欄へフォーカスする（フォーカスで全体が選ばれ、打ち替えられる）。URL欄が無ければfalse */
export function focusBrowserUrl(tabId: TabId): boolean {
  const input = urlInputs.get(tabId);
  if (!input) return false;
  input.focus();
  return true;
}

/** ツールバーの操作先。WebViewのrefのうち使うものだけ */
export interface BrowserToolbarTarget {
  goBack(): void;
  goForward(): void;
  /** `hard`ならキャッシュを使わずに読み直す（スーパーリロード） */
  reload(hard: boolean): void;
  load(options: { src: string }): void;
}

export function createBrowserToolbarState(initialUrl: string) {
  const url = signal(initialUrl);
  const lastKnownUrl = signal(initialUrl);
  const canGoBack = signal(false);
  const canGoForward = signal(false);
  const editing = signal(false);
  return {
    url,
    lastKnownUrl,
    canGoBack,
    canGoForward,
    editing,
    navigated(e: { url: string; canGoBack: boolean; canGoForward: boolean }) {
      canGoBack.set(e.canGoBack);
      canGoForward.set(e.canGoForward);
      if (!e.url) return;
      lastKnownUrl.set(e.url);
      // 打っている途中のURLは、ページの移動で書き換えない
      if (!untracked(editing)) url.set(e.url);
    },
  };
}

export function BrowserToolbar(props: {
  tabId: TabId;
  state: ReturnType<typeof createBrowserToolbarState>;
  target: () => BrowserToolbarTarget | null;
}) {
  const { state } = props;
  // URLを開いた・編集をやめたらURL欄から外す。打ったキーがURL欄へ入り続けないようにする
  const done = () => urlInputs.get(props.tabId)?.blur();
  // Escで取り消したことを、直後に来るonSubmit・onBlurへ伝える
  const cancelled = signal(false);
  return (
    <View class="h-8 flex-row items-center gap-1 border-b border-border bg-background px-1">
      <View
        testID="browser-back"
        class={ICON_BUTTON_CLASS}
        accessibilityLabel="戻る"
        disabled={!state.canGoBack()}
        onPress={() => props.target()?.goBack()}
      >
        <Icon icon={ARROW_LEFT} color={state.canGoBack() ? "foreground" : "muted-foreground"} />
      </View>
      <View
        testID="browser-forward"
        class={ICON_BUTTON_CLASS}
        accessibilityLabel="進む"
        disabled={!state.canGoForward()}
        onPress={() => props.target()?.goForward()}
      >
        <Icon icon={ARROW_RIGHT} color={state.canGoForward() ? "foreground" : "muted-foreground"} />
      </View>
      <View
        testID="browser-reload"
        class={ICON_BUTTON_CLASS}
        accessibilityLabel="再読み込み"
        tooltip={<Hint label="再読み込み" shortcut="Shift+クリックでスーパーリロード" />}
        onPress={(e) => props.target()?.reload(e.modifiers.shift)}
      >
        <Icon icon={ROTATE_CW} />
      </View>
      <Input
        testID="browser-url"
        class={`h-6 flex-1 rounded-md border border-input px-2 text-xs text-foreground ${INPUT_SELECTION}`}
        value={state.url()}
        selectTextOnFocus
        ref={(node) => {
          if (node) urlInputs.set(props.tabId, node);
          else urlInputs.delete(props.tabId);
        }}
        onFocus={() => state.editing.set(true)}
        onBlur={() => {
          state.editing.set(false);
          cancelled.set(false);
        }}
        onChange={(e) => state.url.set(e.value)}
        onKeyPress={(e) => {
          if (e.key !== "Escape") return;
          cancelled.set(true);
          state.url.set(untracked(state.lastKnownUrl));
          done();
        }}
        onSubmit={(e) => {
          if (untracked(cancelled)) return;
          props.target()?.load({ src: normalizeUrl(e.text) });
          done();
        }}
      />
    </View>
  );
}
