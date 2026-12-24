// CLIからブラウザタブを操作するための薄いラッパー。実体（WebViewへの受け渡し）は
// apps/desktop/browser/browser-bridge.tsが注入するrpcへ委譲する。
// タブごとに受け渡し先が変わるため、実体ではなく「そのタブのrpc」を引くアクセサを受け取る。
import type { TabId } from "./tile-layout";

export type BrowserNavigateResult = { ok: true } | { ok: false; error: string };
export type BrowserReloadResult = { ok: true } | { ok: false; error: string };
export type BrowserGetTextResult = { ok: true; text: string } | { ok: false; error: string };
export type BrowserGetHtmlResult = { ok: true; html: string } | { ok: false; error: string };
export type BrowserGetUrlResult = { ok: true; url: string } | { ok: false; error: string };

export interface BrowserBridge {
  navigate(tabId: TabId, url: string): Promise<BrowserNavigateResult>;
  /** 再読み込みする。`hard`ならキャッシュを使わずに読み直す（スーパーリロード） */
  reload(tabId: TabId, hard: boolean): Promise<BrowserReloadResult>;
  getText(tabId: TabId): Promise<BrowserGetTextResult>;
  getHtml(tabId: TabId): Promise<BrowserGetHtmlResult>;
  getUrl(tabId: TabId): Promise<BrowserGetUrlResult>;
}

/** ブラウザタブへの受け渡しに使うrpc.requestの最小構造インターフェース */
export interface BrowserBridgeRpc {
  request: {
    browserNavigate(p: {
      tabId: TabId;
      url: string;
    }): Promise<{ ok: true } | { ok: false; error: string }>;
    browserReload(p: {
      tabId: TabId;
      hard: boolean;
    }): Promise<{ ok: true } | { ok: false; error: string }>;
    execBrowserJs(p: {
      tabId: TabId;
      code: string;
    }): Promise<{ ok: true; result: unknown } | { ok: false; error: string }>;
  };
}

const GET_TEXT_CODE = "return document.body ? document.body.innerText : '';";
const GET_HTML_CODE = "return document.documentElement ? document.documentElement.outerHTML : '';";
const GET_URL_CODE = "return document.location.href;";

export function createBrowserBridge(getRpc: (tabId: TabId) => BrowserBridgeRpc): BrowserBridge {
  async function execText(
    tabId: TabId,
    code: string,
  ): Promise<{ ok: true; value: string } | { ok: false; error: string }> {
    const r = await getRpc(tabId).request.execBrowserJs({ tabId, code });
    if (!r.ok) return r;
    if (typeof r.result !== "string") {
      return { ok: false, error: "unexpected result type from browser tab" };
    }
    return { ok: true, value: r.result };
  }

  return {
    navigate: (tabId, url) => getRpc(tabId).request.browserNavigate({ tabId, url }),
    reload: (tabId, hard) => getRpc(tabId).request.browserReload({ tabId, hard }),
    async getText(tabId) {
      const r = await execText(tabId, GET_TEXT_CODE);
      return r.ok ? { ok: true, text: r.value } : r;
    },
    async getHtml(tabId) {
      const r = await execText(tabId, GET_HTML_CODE);
      return r.ok ? { ok: true, html: r.value } : r;
    },
    async getUrl(tabId) {
      const r = await execText(tabId, GET_URL_CODE);
      return r.ok ? { ok: true, url: r.value } : r;
    },
  };
}
