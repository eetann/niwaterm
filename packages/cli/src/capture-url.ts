// URLのページをheadlessのBun.WebView（Bun 1.3.12以降、macOSはWKWebView）で開いてPNGにする。
// アプリ側で撮れないとき（nsh版）に、`browser screenshot`がアプリの代わりに撮る。
// アプリのElectrobun版（src/bun/browser-screenshot.ts）と同じやり方・同じ大きさにそろえる。

const NAVIGATE_TIMEOUT_MS = 15000;
const VIEWPORT_WIDTH = 1280;
const VIEWPORT_HEIGHT = 800;

export async function captureUrl(
  url: string,
): Promise<{ ok: true; data: Blob } | { ok: false; error: string }> {
  if (typeof Bun.WebView !== "function") {
    return { ok: false, error: `this Bun (${Bun.version}) has no Bun.WebView; use Bun 1.3.12+` };
  }
  const view = new Bun.WebView({ width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT });
  try {
    await Promise.race([
      view.navigate(url),
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error("navigation timed out")), NAVIGATE_TIMEOUT_MS);
      }),
    ]);
    return { ok: true, data: await view.screenshot({ format: "png" }) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    view.close();
  }
}
