// CLIの`niwa browser *`から、描いているブラウザタブのWebViewを操作する。
// 中身の組み立てはElectrobun版と同じコアのcreateBrowserBridgeで、ここはWebViewへの受け渡しだけをする。

import type { WebViewProps } from "nsh";
import { createBrowserBridge, type BrowserBridge } from "../../../src/core/browser-bridge";
import type { TabId } from "../../../src/core/tile-layout";

/** WebViewのref（nshは型を書き出していないので、refの受け取り口から引く） */
export type WebViewRef = Parameters<
  Extract<NonNullable<WebViewProps["ref"]>, (node: never) => void>
>[0];

/** 描いているブラウザタブのWebView。タブを描いている間だけ入っている */
const webViews = new Map<TabId, WebViewRef>();

/** ブラウザタブのWebViewを覚える。返す関数で忘れる */
export function registerWebView(tabId: TabId, ref: WebViewRef): () => void {
  webViews.set(tabId, ref);
  return () => {
    if (webViews.get(tabId) === ref) webViews.delete(tabId);
  };
}

/** タブを描いていない（別のBoard・ワークスペースにある）ときの答え */
const NOT_SHOWN = {
  ok: false as const,
  error: "the browser tab is not shown; switch to its board first",
};

export function createNshBrowserBridge(): BrowserBridge {
  return createBrowserBridge((tabId) => ({
    request: {
      async browserNavigate({ url }) {
        const ref = webViews.get(tabId);
        if (!ref) return NOT_SHOWN;
        ref.load({ src: url });
        return { ok: true };
      },
      async execBrowserJs({ code }) {
        const ref = webViews.get(tabId);
        if (!ref) return NOT_SHOWN;
        try {
          // コアのコードは関数の本体（return文）なので、即時関数で包んで値を返させる
          const { value } = await ref.evaluate(`(() => { ${code} })()`, { timeout: 10_000 });
          return { ok: true, result: value };
        } catch (err) {
          return { ok: false, error: String(err) };
        }
      },
    },
  }));
}

/** ブラウザタブ1つ分のWebViewの受け口。`attach`をWebViewのrefへ渡す */
export function webViewSlot(tabId: TabId) {
  let current: WebViewRef | null = null;
  let forget: (() => void) | null = null;
  return {
    attach(node: WebViewRef) {
      current = node;
      forget?.();
      forget = registerWebView(tabId, node);
    },
    get: () => current,
    dispose() {
      forget?.();
      forget = null;
    },
  };
}
