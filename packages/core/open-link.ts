// OSC 8ハイパーリンク等、PTY越しの出力（リモートホスト由来を含む）に埋め込まれたURLを
// クリックで開く前のスキーム検証。file:/javascript:等の危険なスキームは開かず、
// 外部で開く用途として妥当なものだけ許可する
const ALLOWED_SCHEMES = new Set(["http:", "https:", "mailto:"]);

/**
 * URLのスキーム（`https:`）を小文字で返す。スキームが無ければnull。
 * `URL`はサーバーのQuickJSに無いので使わない。`URL`と違って途中のタブ・改行は取り除かないので、
 * `java\nscript:`のような書き方はスキームの無いものとして弾く
 */
function schemeOf(url: string): string | null {
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):/u.exec(url.trimStart());
  return m ? `${m[1]!.toLowerCase()}:` : null;
}

export function isAllowedLinkUrl(url: string): boolean {
  const scheme = schemeOf(url);
  return scheme !== null && ALLOWED_SCHEMES.has(scheme);
}

/**
 * niwaterm内のブラウザタブで開けるURLか。mailto:はOS側のメールクライアントへ渡すものなので、
 * link.openがbrowser-tabでも外部で開く必要がある
 */
export function isBrowserTabUrl(url: string): boolean {
  const scheme = schemeOf(url);
  return scheme === "http:" || scheme === "https:";
}
