// ブラウザタブ1つ。URLのページをWebViewで出す。設定のcustomViewのURLなら、HTMLのあるディレクトリを127.0.0.1で配ってそこを開き
// （nshのWebViewはfile:を開けないため。配れないときはHTMLを文字列で渡すので、相対パスの画像などは読めない）、
// ページへ`window.niwaterm`（`call(name, payload)`で設定のhandlersを呼ぶ）を入れる。

import type { ResolvedCustomViewConfig } from "@niwaterm/config";
import { cleanup, effect, signal, token, untracked, View, WebView } from "nsh";
import type { ParsedKeyBinding } from "@niwaterm/config";
import type { KeyboardEventLike } from "../../../packages/core/tile-keybindings";
import {
  buildBrowserKeyForwardScript,
  parseBrowserKeyForwardMessage,
} from "../../../packages/core/browser-key-forward";
import { buildBrowserDragShimScript } from "../../../packages/core/browser-drag-shim";
import {
  buildHardReloadScript,
  HARD_RELOAD_HEADERS,
} from "../../../packages/core/browser-hard-reload";
import { remoteHostContext } from "../server/host-context";
import { AppInfo } from "niwaterm-native";
import { hostPlatform } from "../host-platform";
import type { TabId } from "../../../packages/core/tile-layout";
import type { AppConfig } from "../config/app-config";
import type { AppState } from "../layout/app-state";
import { webViewSlot } from "./browser-bridge";
import { BrowserToolbar, createBrowserToolbarState } from "./BrowserToolbar";

/** JSONを式としてスクリプトへ埋め込む。U+2028/U+2029はJSでは行終端扱いなので逃がす */
function jsLiteral(value: unknown): string {
  return JSON.stringify(value ?? null)
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

/**
 * ページの`window.niwaterm`。呼び出しは`window.nsh.postMessage`でアプリへ送り、結果は
 * `__niwatermResolveCall`で返る。定義し終えた合図に`niwaterm:ready`を投げる
 */
function bootstrapScript(handlerNames: string[]): string {
  const theme = {
    background: token("background"),
    foreground: token("foreground"),
    backgroundImage: "none",
  };
  return `(() => {
    if (window.niwaterm) return;
    const pending = new Map();
    let seq = 0;
    window.__niwatermResolveCall = (callId, res) => {
      const entry = pending.get(callId);
      if (!entry) return;
      pending.delete(callId);
      if (res && res.ok) entry.resolve(res.result);
      else entry.reject(new Error((res && res.error) || "customView call failed"));
    };
    window.niwaterm = {
      handlers: ${jsLiteral(handlerNames)},
      theme: ${jsLiteral(theme)},
      call(name, payload) {
        return new Promise((resolve, reject) => {
          const callId = "cv-" + ++seq;
          pending.set(callId, { resolve, reject });
          window.nsh.postMessage(JSON.stringify({
            niwatermCall: { callId, name, payload: payload === undefined ? null : payload },
          }));
        });
      },
    };
    window.dispatchEvent(new Event("niwaterm:ready"));
  })();`;
}

/** スーパーリロードの下ごしらえ（ページの中でのキャッシュの掃除）を待つ長さ。過ぎたらそのまま読み直す */
const HARD_RELOAD_PREPARE_TIMEOUT_MS = 10_000;

/** `file:`のURLをファイルのパスにする（Windowsは`file:///C:/...`） */
function filePathOf(url: string): string {
  const path = decodeURIComponent(url.replace(/^file:\/\//u, ""));
  return /^\/[A-Za-z]:/u.test(path) ? path.slice(1) : path;
}

function parseCall(data: string): { callId: string; name: string; payload: unknown } | null {
  try {
    const message = JSON.parse(data) as { niwatermCall?: unknown };
    const call = message.niwatermCall as Record<string, unknown> | undefined;
    if (!call || typeof call["callId"] !== "string" || typeof call["name"] !== "string") {
      return null;
    }
    return { callId: call["callId"], name: call["name"], payload: call["payload"] };
  } catch {
    return null;
  }
}

/** ページで押されたキーの受け口（prefixと2打目をアプリのキーの割り当てへ回す） */
export interface BrowserKeySink {
  prefix(): ParsedKeyBinding | null;
  feedKey(e: KeyboardEventLike): void;
  reset(): void;
}

export interface BrowserTabProps {
  app: AppState;
  config: AppConfig;
  tabId: TabId;
  /** 開いたときのURL。部品を作ったときの値を使い、以降の移動はWebViewに任せる */
  url: string;
  visible: boolean;
  keys?: BrowserKeySink | undefined;
  /** 戻る・進む・再読み込みのボタンとURL欄を出す（タイルのタブ。サイドバーのビューには出さない） */
  toolbar?: boolean;
  /** ページがフォーカスを取った・押された（キー転送のスクリプトが知らせる） */
  onPageFocus?: () => void;
}

export function BrowserTab(props: BrowserTabProps) {
  const { app, config, tabId, url } = props;
  const view: ResolvedCustomViewConfig | undefined = config
    .resolved()
    .customViews.find((v) => v.url === url);
  const served = view ? AppInfo.customViewUrl(filePathOf(url)) : null;
  const html = view && served === null ? AppInfo.readTextFile(filePathOf(url)) : null;
  // WindowsのWebView2はページのドラッグをOSへ渡しても戻ってこないので、ページ内で組み立てる
  // （packages/core/browser-drag-shim.ts）
  const dragShim = hostPlatform() === "win32" ? buildBrowserDragShimScript() : "";
  const bootstrap = () => (view ? bootstrapScript(view.handlerNames) : "") + keyScript() + dragShim;
  // URL欄には配るURL（127.0.0.1）ではなく、設定に書いたfile:のURLで出す
  const shownUrl = (u: string) => {
    if (served === null) return u;
    const from = served.slice(0, served.lastIndexOf("/") + 1);
    return u.startsWith(from) ? url.slice(0, url.lastIndexOf("/") + 1) + u.slice(from.length) : u;
  };
  // 接続先のホストを見ているなら、`localhost`はホストPCの開発サーバーへ中継して開く。モデル・URL欄には元のURLを出す
  const tunnel = view ? null : (remoteHostContext()?.tunnelUrls ?? null);
  const toLocal = (u: string) => (tunnel ? tunnel.toLocal(u) : u);
  const fromLocal = (u: string) => (tunnel ? tunnel.fromLocal(u) : u);
  // 再読み込みで開き直すURL。インラインのHTMLには開き直すURLが無いのでnull
  const currentSrc = signal<string | null>(html !== null ? null : (served ?? toLocal(url)));
  // 再読み込みは`reload()`ではなく今のURLの`load`にする。最初の読み込みが失敗した
  // （開発サーバーがまだ立っていない）WebViewは`reload()`しても何も描かず、URLを開き直したときだけ描くため。
  // スーパーリロードは、先にページの中でキャッシュを掃除してから読み直す（packages/core/browser-hard-reload.ts）
  const reload = async (hard: boolean) => {
    const webView = slot.get();
    if (!webView) return;
    if (hard) {
      try {
        await webView.evaluate(buildHardReloadScript(), {
          timeout: HARD_RELOAD_PREPARE_TIMEOUT_MS,
        });
      } catch {
        // 読み込みに失敗したページ・evaluateの無い環境では掃除できない。ページ本体だけでも新しく読む
      }
      // 掃除を待つ間にタブが閉じられていたら読み直さない
      if (slot.get() !== webView) return;
    }
    const src = untracked(currentSrc);
    if (src === null) webView.reload();
    else if (hard) webView.load({ src, headers: { ...HARD_RELOAD_HEADERS } });
    else webView.load({ src });
  };
  const slot = webViewSlot(tabId, reload);
  const toolbar = createBrowserToolbarState(url);
  cleanup(() => slot.dispose());
  const toolbarTarget = () => {
    const webView = slot.get();
    if (!webView) return null;
    return {
      goBack: () => webView.goBack(),
      goForward: () => webView.goForward(),
      load: (options: { src: string }) => webView.load({ ...options, src: toLocal(options.src) }),
      reload: (hard: boolean) => void reload(hard),
    };
  };

  // prefixが変わったら、読み込み済みのページのリスナへも新しいprefixを渡す（スクリプトは二重に登録しない）
  effect(() => {
    const prefix = props.keys?.prefix() ?? null;
    untracked(() => slot.get()?.injectJavaScript(buildBrowserKeyForwardScript(prefix)));
  });
  const keyScript = () =>
    props.keys || props.onPageFocus
      ? buildBrowserKeyForwardScript(untracked(() => props.keys?.prefix() ?? null))
      : "";

  const onMessage = (data: string) => {
    const key = parseBrowserKeyForwardMessage(data);
    if (key) {
      if (key.kind === "reset") props.keys?.reset();
      else if (key.kind === "focus") props.onPageFocus?.();
      else props.keys?.feedKey(key.event);
      return;
    }
    if (!view) return;
    const call = parseCall(data);
    if (!call) return;
    void config
      .resolved()
      .customViewHandlers.run(view.id, call.name, call.payload)
      .then((result) => {
        slot
          .get()
          ?.injectJavaScript(
            `window.__niwatermResolveCall && window.__niwatermResolveCall(${jsLiteral(call.callId)}, ${jsLiteral(result)});`,
          );
      });
  };

  return (
    <View
      class="absolute inset-0"
      style={props.visible ? undefined : { opacity: 0, pointerEvents: "none" }}
    >
      <If when={props.toolbar}>
        {() => <BrowserToolbar tabId={tabId} state={toolbar} target={toolbarTarget} />}
      </If>
      <WebView
        class="flex-1"
        ref={(node) => slot.attach(node)}
        {...(html !== null
          ? {
              // file:のbaseUrlは渡さない。インラインのHTMLはbaseUrlの生まれ（origin）で動き、
              // nshはWebViewにhttp・httpsしか許さないため、file:を渡すとページごと拒まれる
              html,
              injectedJavaScriptBeforeContentLoaded: bootstrap(),
            }
          : { src: served ?? toLocal(url), injectedJavaScriptBeforeContentLoaded: bootstrap() })}
        onMessage={(e) => onMessage(e.data)}
        onNavigationStateChange={(e) => {
          // エラーページなどhttp(s)でないURLは開き直す先にしない
          if (untracked(currentSrc) !== null && /^https?:/i.test(e.url)) currentSrc.set(e.url);
          toolbar.navigated({ ...e, url: shownUrl(fromLocal(e.url)) });
          // カスタムビューのURLは設定のものから動かさない。配るURLはアプリを起動し直すたびに変わる
          if (!view && e.url && !e.loading) app.manager.setBrowserTabUrl(tabId, fromLocal(e.url));
        }}
      />
    </View>
  );
}
