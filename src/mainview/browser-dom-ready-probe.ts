/**
 * 取りこぼしたdom-readyを補うために、ブラウザタブ内で読み込み状態を調べるコード。
 * buildExecBrowserJsScriptへ渡すasync関数本体として使う
 */
export const DOM_READY_PROBE_CODE =
  "return { readyState: document.readyState, href: location.href };";

/**
 * DOM_READY_PROBE_CODEの結果から、初回ロードが済んでいるかを判定する。
 * webviewの生成直後はナビゲーション開始前の空ドキュメント（about:blank）で
 * readyStateがcompleteになっているため、初期URLがabout:blankでない限りは読み込み済みと見なさない
 */
export function isDomReadyProbeLoaded(result: unknown, initialUrl: string): boolean {
  if (!result || typeof result !== "object") return false;
  const { readyState, href } = result as { readyState?: unknown; href?: unknown };
  if (readyState !== "complete" || typeof href !== "string") return false;
  return href !== "about:blank" || initialUrl === "about:blank";
}
