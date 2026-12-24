// ブラウザタブとカスタムビュー。ページの内容はCLIの`browser get-text`/`get-html`で読む。
// ページはテストのプロセスで立てたローカルのHTTPサーバーから出す（外のネットワークに頼らない）

import { afterAll, beforeAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { js, launchApp, type TestApp } from "../harness/app";
import { pickId } from "../harness/niwa";
import { waitFor } from "../harness/wait";

const VIEW_HTML = `<!doctype html>
<meta charset="utf-8">
<body><div id="out">waiting</div>
<script>
  function whenReady() {
    if (window.niwaterm) return Promise.resolve();
    return new Promise((resolve) => window.addEventListener("niwaterm:ready", resolve, { once: true }));
  }
  whenReady().then(async () => {
    const out = document.getElementById("out");
    const echoed = await niwaterm.call("echo", { text: "hello" });
    let failed = "no-error";
    try { await niwaterm.call("fail"); } catch (err) { failed = "caught-error"; }
    out.textContent = "view-result=" + echoed + "/" + failed;
  });
</script>`;

let app: TestApp;
let server: ReturnType<typeof Bun.serve>;
/** `/cached.js`を配った回数。長くキャッシュさせるので、スーパーリロードしたときだけ増える */
let cachedScriptServed = 0;

beforeAll(async () => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const name = new URL(req.url).pathname.slice(1);
      if (name === "cached.js") {
        cachedScriptServed += 1;
        return new Response(
          `document.getElementById("p").textContent = "script-v${cachedScriptServed}-marker";`,
          {
            headers: {
              "content-type": "text/javascript; charset=utf-8",
              "cache-control": "max-age=3600",
            },
          },
        );
      }
      if (name === "cached") {
        return new Response(
          `<!doctype html><title>cached</title><p id="p">loading</p><script src="/cached.js"></script>`,
          {
            headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" },
          },
        );
      }
      return new Response(
        `<!doctype html><title>${name}</title><p id="p">page-${name}-marker</p>`,
        {
          headers: { "content-type": "text/html; charset=utf-8" },
        },
      );
    },
  });
  app = await launchApp({
    config: (root) => {
      writeFileSync(join(root, "config", "view.html"), VIEW_HTML);
      return {
        customViews: [
          {
            id: "e2e-view",
            name: "E2E",
            path: "./view.html",
            handlers: {
              echo: js(`async (payload) => "pong:" + payload.text`),
              fail: js(`async () => { throw new Error("handler failed"); }`),
            },
          },
        ],
      };
    },
  });
});

afterAll(async () => {
  await app?.stop();
  await server?.stop(true);
});

const pageUrl = (name: string) => `http://127.0.0.1:${server.port}/${name}`;

async function activeBoard() {
  const tree = await app.niwa.list();
  return tree.workspaces.find((w) => w.active)!.boards.find((b) => b.active)!;
}

async function waitForText(tabId: string, marker: string): Promise<string> {
  let last = "";
  try {
    return await waitFor(async () => {
      const result = await app.niwa.run(["browser", "get-text", "--tab", tabId]);
      last = result.stdout + result.stderr;
      return result.code === 0 && last.includes(marker) ? last : undefined;
    });
  } catch (err) {
    throw new Error(`${(err as Error).message}\n--- 最後の内容 ---\n${last}`);
  }
}

test("tab new --urlでブラウザタブが開き、ページの内容をget-text・get-htmlで読める", async () => {
  const tileId = (await activeBoard()).tiles[0]!.id;
  const tabId = pickId(
    await app.niwa.ok(["tab", "new", "--tile", tileId, "--url", pageUrl("a")]),
    "tab",
  );
  const tab = await app.niwa.findTab(tabId);
  expect(tab?.kind).toBe("browser");
  await waitForText(tabId, "page-a-marker");
  const html = await app.niwa.ok(["browser", "get-html", "--tab", tabId]);
  expect(html).toContain('id="p"');
});

test("browser navigateで別のページへ移り、タブのURLも変わる", async () => {
  const tabId = (await activeBoard()).tabs.find((t) => t.kind === "browser")!.id;
  await app.niwa.ok(["browser", "navigate", "--tab", tabId, "--url", pageUrl("b")]);
  await waitForText(tabId, "page-b-marker");
  await waitFor(async () => (await app.niwa.findTab(tabId))?.url === pageUrl("b"), {
    message: "タブのURLが移動先になりませんでした",
  });
});

test("browser reload --hardは、長くキャッシュさせたスクリプトも取り直して読み直す", async () => {
  const tileId = (await activeBoard()).tiles[0]!.id;
  const tabId = pickId(
    await app.niwa.ok(["tab", "new", "--tile", tileId, "--url", pageUrl("cached")]),
    "tab",
  );
  // ページが動かしたスクリプトの版（配った回数）
  const shownVersion = async () =>
    Number(/script-v(\d+)-marker/u.exec(await waitForText(tabId, "script-v"))?.[1] ?? 0);
  await waitForText(tabId, "script-v1-marker");
  await app.niwa.ok(["browser", "reload", "--tab", tabId]);
  await waitForText(tabId, "script-v");
  const before = await shownVersion();

  await app.niwa.ok(["browser", "reload", "--tab", tabId, "--hard"]);
  expect(cachedScriptServed).toBeGreaterThan(before);
  await waitFor(async () => (await shownVersion()) > before, {
    message: "スーパーリロードしても古いスクリプトのままでした",
  });
  await app.niwa.ok(["tab", "close", "--tab", tabId]);
});

test("browserのコマンドはターミナルのタブには使えない", async () => {
  const terminal = (await activeBoard()).tabs.find((t) => t.kind === "terminal")!.id;
  const result = await app.niwa.run(["browser", "get-text", "--tab", terminal]);
  expect(result.code).not.toBe(0);
});

test("カスタムビューをタブで開くと、HTMLからhandlersを呼べて、例外はHTML側のエラーになる", async () => {
  const tileId = (await activeBoard()).tiles[0]!.id;
  const tabId = pickId(
    await app.niwa.ok(["tab", "new", "--tile", tileId, "--custom-view", "--view", "e2e-view"]),
    "tab",
  );
  const text = await waitForText(tabId, "view-result=");
  expect(text).toContain("view-result=pong:hello/caught-error");
});

test("sidebar switchで設定したビューへ切り替えられ、無いビューは失敗する", async () => {
  expect(await app.niwa.ok(["config", "show"])).toContain("e2e-view");
  await app.niwa.ok(["sidebar", "switch", "--view", "e2e-view"]);
  await app.niwa.ok(["sidebar", "switch", "--view", "workspaces"]);
  const result = await app.niwa.run(["sidebar", "switch", "--view", "no-such-view"]);
  expect(result.code).not.toBe(0);
});
