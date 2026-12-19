import type { NiwaLinkEvent } from "@niwaterm/config";
import { expect, test } from "nsh/test";
import { resolveLink } from "../../../packages/core/config-resolve";
import type { TabContextSource } from "../../../packages/core/tab-context";
import { createPaneLinks, linkAtClick, openTerminalLink } from "./links";

const link = resolveLink(null, "darwin");

const source: TabContextSource = {
  listTabVars: () => ({}),
  getTabName: () => "tab",
  getTabVar: () => ({ found: false, reason: "not-set" }),
  locateTab: () => ({ tileId: "tile-1", boardId: "board-1", workspaceId: "ws-1" }),
  isTabVisible: () => true,
  getFocusedTileId: () => "tile-1",
};

const cellsOf = (line: string) => Array.from(line);

test("クリックした位置にOSC 8のリンクがあれば、平文のURLより優先して開く", () => {
  const found = linkAtClick(
    {
      hyperlink: "https://osc8.example",
      hyperlinkText: "docs",
      cells: cellsOf("see https://plain.example"),
      col: 6,
    },
    link,
  );
  expect(found).toEqual({ url: "https://osc8.example", text: "docs" });
});

test("URLを見せているOSC 8のリンクは、末尾に混ざった日本語をリンク先から外す", () => {
  const text = "https://example.com/docsを参照";
  const found = linkAtClick(
    { hyperlink: encodeURI(text), hyperlinkText: text, cells: cellsOf(text), col: 0 },
    link,
  );
  expect(found).toEqual({ url: "https://example.com/docs", text });
});

test("OSC 8のリンクが無ければlink.rulesで平文から探す", () => {
  const cells = cellsOf("mail a@b.jp now");
  expect(linkAtClick({ hyperlink: null, hyperlinkText: "", cells, col: 6 }, link)).toEqual({
    url: "mailto:a@b.jp",
    text: "a@b.jp",
  });
  expect(linkAtClick({ hyperlink: null, hyperlinkText: "", cells, col: 1 }, link)).toBeNull();
});

test("ハンドラが無ければ既定の処理へ、あればハンドラへイベントを渡す", () => {
  const defaults: NiwaLinkEvent[] = [];
  const handled: NiwaLinkEvent[] = [];
  openTerminalLink(
    { source, handler: null, runDefault: (e) => defaults.push(e) },
    "tab-1",
    "https://a.example",
    "a",
  );
  openTerminalLink(
    { source, handler: (e) => void handled.push(e), runDefault: (e) => defaults.push(e) },
    "tab-1",
    "https://b.example",
    "b",
  );
  expect(defaults.map((e) => [e.url, e.tileId])).toEqual([["https://a.example", "tile-1"]]);
  expect(handled.map((e) => e.url)).toEqual(["https://b.example"]);
});

test("許可していないスキームのリンクはどこへも渡さない", () => {
  const opened: string[] = [];
  const host = {
    source,
    handler: (e: NiwaLinkEvent) => void opened.push(e.url),
    runDefault: (e: NiwaLinkEvent) => opened.push(e.url),
  };
  openTerminalLink(host, "tab-1", "file:///etc/passwd", "x");
  openTerminalLink(host, "tab-1", "javascript:alert(1)", "x");
  expect(opened).toEqual([]);
});

test("ホバーした平文のURLに下線の位置を返し、外れたら消す", () => {
  const links = createPaneLinks({ link: () => link, onOpen: () => {} });
  const cells = cellsOf("go https://e.com/x.");
  links.onLinkHover({ cells, col: 5, row: 2 });
  expect(links.highlight()).toEqual([2, 3, 18]);
  links.onLinkHover({ cells, col: 1, row: 2 });
  expect(links.highlight()).toBeNull();
  links.onLinkHover({ cells, col: 5, row: 2 });
  links.onLinkLeave();
  expect(links.highlight()).toBeNull();
});

test("別の端末でホバーしたら、前の端末の下線は消える", () => {
  const a = createPaneLinks({ link: () => link, onOpen: () => {} });
  const b = createPaneLinks({ link: () => link, onOpen: () => {} });
  const cells = cellsOf("https://e.com");
  a.onLinkHover({ cells, col: 0, row: 0 });
  b.onLinkHover({ cells, col: 0, row: 1 });
  expect(a.highlight()).toBeNull();
  expect(b.highlight()).toEqual([1, 0, 13]);
});

test("修飾キー・クリックは設定に従う", () => {
  const opened: string[] = [];
  const links = createPaneLinks({
    link: () => ({ ...link, modifier: "alt" }),
    onOpen: (url) => opened.push(url),
  });
  expect(links.modifier()).toBe("alt");
  links.onLinkClick({
    hyperlink: null,
    hyperlinkText: "",
    cells: cellsOf("x https://e.com"),
    col: 4,
  });
  links.onLinkClick({ hyperlink: null, hyperlinkText: "", cells: cellsOf("nothing here"), col: 4 });
  expect(opened).toEqual(["https://e.com"]);
});
