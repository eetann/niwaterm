import { describe, expect, test } from "./testing";
import { buildHardReloadScript, HARD_RELOAD_MAX_REFETCH } from "./browser-hard-reload";

interface FetchCall {
  url: string;
  init: { cache?: string; credentials?: string; mode?: string };
}

interface PageOptions {
  href?: string;
  resources?: { name: string; initiatorType: string }[];
  serviceWorker?: boolean;
  caches?: boolean;
  failingFetch?: boolean;
}

/** スクリプトをページの代わりの値の中で動かし、何をしたかを返す */
async function runInPage(options: PageOptions = {}) {
  const href = options.href ?? "http://localhost:5173/app/#top";
  const fetches: FetchCall[] = [];
  const unregistered: string[] = [];
  const deletedCaches: string[] = [];
  const order: string[] = [];
  const navigator = {
    serviceWorker:
      options.serviceWorker === false
        ? undefined
        : {
            getRegistrations: async () =>
              ["sw-a", "sw-b"].map((id) => ({
                unregister: async () => {
                  order.push("unregister");
                  unregistered.push(id);
                  return true;
                },
              })),
          },
  };
  const caches =
    options.caches === false
      ? undefined
      : {
          keys: async () => ["v1", "v2"],
          delete: async (key: string) => {
            order.push("cache-delete");
            deletedCaches.push(key);
            return true;
          },
        };
  const location = { href, origin: new URL(href).origin };
  const performance = { getEntriesByType: () => options.resources ?? [] };
  const fetch = async (url: string, init: FetchCall["init"]) => {
    order.push("fetch");
    fetches.push({ url, init });
    if (options.failingFetch) throw new TypeError("Failed to fetch");
    return {};
  };
  const run = new Function(
    "navigator",
    "window",
    "location",
    "performance",
    "fetch",
    `return ${buildHardReloadScript()};`,
  ) as (...args: unknown[]) => Promise<number>;
  const result = await run(navigator, { caches }, location, performance, fetch);
  return { result, fetches, unregistered, deletedCaches, order };
}

describe("buildHardReloadScript", () => {
  test("Service Workerの登録を外し、Cache Storageを空にしてから取り直す", async () => {
    const page = await runInPage();
    expect(page.unregistered).toEqual(["sw-a", "sw-b"]);
    expect(page.deletedCaches).toEqual(["v1", "v2"]);
    expect(page.order.indexOf("fetch")).toBeGreaterThan(page.order.lastIndexOf("unregister"));
    expect(page.order.indexOf("fetch")).toBeGreaterThan(page.order.lastIndexOf("cache-delete"));
  });

  test("ページ本体と読んだリソースをcache: reloadで取り直す。fetch・XHRで読んだものは取り直さない", async () => {
    const page = await runInPage({
      resources: [
        { name: "http://localhost:5173/assets/main.js", initiatorType: "script" },
        { name: "http://localhost:5173/assets/style.css", initiatorType: "link" },
        { name: "http://localhost:5173/api/items", initiatorType: "fetch" },
        { name: "http://localhost:5173/api/legacy", initiatorType: "xmlhttprequest" },
        { name: "https://cdn.example.com/logo.png", initiatorType: "img" },
      ],
    });
    expect(page.fetches.map((f) => f.url)).toEqual([
      "http://localhost:5173/app/",
      "http://localhost:5173/assets/main.js",
      "http://localhost:5173/assets/style.css",
      "https://cdn.example.com/logo.png",
    ]);
    expect(page.fetches.every((f) => f.init.cache === "reload")).toBe(true);
    expect(page.result).toBe(4);
  });

  test("別オリジンのリソースはno-corsで取り直す（CORSを許していないCDNでもHTTPキャッシュは入れ替わる）", async () => {
    const page = await runInPage({
      resources: [{ name: "https://cdn.example.com/logo.png", initiatorType: "img" }],
    });
    expect(page.fetches[0]?.init).toEqual({
      cache: "reload",
      credentials: "include",
      mode: "same-origin",
    });
    expect(page.fetches[1]?.init).toEqual({
      cache: "reload",
      credentials: "include",
      mode: "no-cors",
    });
  });

  test("同じURL・http(s)でないURLは取り直さない", async () => {
    const page = await runInPage({
      resources: [
        { name: "http://localhost:5173/app/", initiatorType: "navigation" },
        { name: "http://localhost:5173/a.js", initiatorType: "script" },
        { name: "http://localhost:5173/a.js", initiatorType: "script" },
        { name: "data:image/png;base64,AAAA", initiatorType: "img" },
        { name: "blob:http://localhost:5173/1234", initiatorType: "img" },
      ],
    });
    expect(page.fetches.map((f) => f.url)).toEqual([
      "http://localhost:5173/app/",
      "http://localhost:5173/a.js",
    ]);
  });

  test("取り直すURLは上限で打ち切る", async () => {
    const resources = Array.from({ length: HARD_RELOAD_MAX_REFETCH + 50 }, (_, i) => ({
      name: `http://localhost:5173/chunk-${i}.js`,
      initiatorType: "script",
    }));
    const page = await runInPage({ resources });
    expect(page.fetches).toHaveLength(HARD_RELOAD_MAX_REFETCH);
  });

  test("Service Worker・Cache Storageが無いページや、取り直しに失敗しても解決する", async () => {
    const page = await runInPage({ serviceWorker: false, caches: false, failingFetch: true });
    expect(page.result).toBe(1);
  });
});
