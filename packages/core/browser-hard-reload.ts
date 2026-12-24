/**
 * ブラウザタブのスーパーリロード（キャッシュを使わない再読み込み）の下ごしらえをするスクリプト。
 *
 * nshのWebViewのrefは`reload()`しか持たず、キャッシュを飛ばして読み直す手段が無い。そこで、
 * 読み直す前にページの中で次の3つを済ませ、続く`load`が新しい中身を読むようにする。
 *
 * 1. Service Workerの登録を外す（残っているとSWが古い中身を返し続ける）
 * 2. Cache Storageを空にする
 * 3. ページ本体と、ページが読んだ画像・スクリプト・CSSなどを`fetch(url, { cache: "reload" })`で取り直し、
 *    HTTPキャッシュの中身を新しいものへ入れ替える
 *
 * 取り直すときはcookieを付ける（`credentials: "include"`）。`<script>`・`<img>`・`<link>`はcookie付きで読むので、
 * 同じ条件で取り直さないとキャッシュの別の入れ物に入って、読み直したページが古い中身を使い続けることがある。
 *
 * `fetch`・`XMLHttpRequest`で読んだもの（APIの呼び出し）は取り直さない。キャッシュに残る類のものではなく、
 * 取り直すとGETでも副作用のあるAPIを叩き直してしまうため。
 *
 * WebViewの`evaluate`へ渡すと、終わったときに取り直したURLの数で解決する。
 */

/** 取り直すURLの上限。リソースを大量に読むページで、取り直しだけで待たされ続けないようにする */
export const HARD_RELOAD_MAX_REFETCH = 300;

/** 取り直さないリソースの種類（PerformanceResourceTimingの`initiatorType`） */
const SKIPPED_INITIATORS = ["fetch", "xmlhttprequest", "beacon"];

/** スーパーリロードの下ごしらえをするスクリプト（式。評価するとPromiseになる） */
export function buildHardReloadScript(): string {
  return `(async () => {
    const settle = (p) => Promise.resolve(p).then(() => {}, () => {});
    const jobs = [];
    try {
      const sw = navigator.serviceWorker;
      if (sw && typeof sw.getRegistrations === "function") {
        jobs.push(sw.getRegistrations().then((regs) => Promise.all(regs.map((r) => settle(r.unregister())))));
      }
    } catch {}
    try {
      const store = window.caches;
      if (store && typeof store.keys === "function") {
        jobs.push(store.keys().then((keys) => Promise.all(keys.map((k) => settle(store.delete(k))))));
      }
    } catch {}
    await Promise.all(jobs.map(settle));

    const skipped = ${JSON.stringify(SKIPPED_INITIATORS)};
    const urls = new Set();
    const add = (raw) => {
      if (urls.size >= ${HARD_RELOAD_MAX_REFETCH}) return;
      try {
        const u = new URL(raw, location.href);
        if (u.protocol !== "http:" && u.protocol !== "https:") return;
        u.hash = "";
        urls.add(u.href);
      } catch {}
    };
    add(location.href);
    try {
      for (const entry of performance.getEntriesByType("resource")) {
        if (!skipped.includes(entry.initiatorType)) add(entry.name);
      }
    } catch {}
    if (typeof fetch !== "function") return 0;
    await Promise.all([...urls].map((url) => {
      const sameOrigin = new URL(url).origin === location.origin;
      return settle(fetch(url, {
        cache: "reload",
        credentials: "include",
        mode: sameOrigin ? "same-origin" : "no-cors",
      }));
    }));
    return urls.size;
  })()`;
}

/**
 * 下ごしらえの後でページ本体を読み直すときに付けるヘッダ。ページ本体の要求にしか付かないが、
 * 下ごしらえのスクリプトが動かせなかったとき（読み込みに失敗したページなど）にもページ本体だけは新しくする
 */
export const HARD_RELOAD_HEADERS: Readonly<Record<string, string>> = {
  "Cache-Control": "no-cache",
  Pragma: "no-cache",
};
