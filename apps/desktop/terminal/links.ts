// 端末の出力の中のリンク（OSC 8のリンクと、`link.rules`で見つける平文のURL）を開く。
// TerminalPaneは修飾キーを押しながらのホバー・クリックで行の文字を知らせるだけで、
// 平文のURLの判定と開き方（`niwa.on("open-link")`・`link.open`）はここで決める。
// 判定をRust側へ持たないのは、`link.rules`がJSの正規表現で書かれるため。

import type { NiwaLinkEvent, NiwaLinkHandler, ResolvedLinkConfig } from "@niwaterm/config";
import { signal } from "nsh";
import {
  type CompiledLinkRule,
  compileLinkRules,
  findLinkInCells,
  trimAutolinkedHyperlink,
} from "../../../packages/core/link-detect";
import { isAllowedLinkUrl } from "../../../packages/core/open-link";
import { linkEventOf, type TabContextSource } from "../../../packages/core/tab-context";
import type { TabId } from "../../../packages/core/tile-layout";
import type { AppConfig } from "../config/app-config";

/** 解決済みのルール列ごとのコンパイル結果。設定を読み直すまで同じ配列が渡るので使い回す */
const compiledByRules = new WeakMap<ResolvedLinkConfig["rules"], CompiledLinkRule[]>();

function compiledRules(link: ResolvedLinkConfig): CompiledLinkRule[] {
  let compiled = compiledByRules.get(link.rules);
  if (!compiled) {
    compiled = compileLinkRules(link.rules);
    compiledByRules.set(link.rules, compiled);
  }
  return compiled;
}

/** TerminalPaneの`onLinkClick`に届くもの */
export interface LinkClickEvent {
  hyperlink: string | null;
  hyperlinkText: string;
  cells: string[];
  col: number;
}

/** OSC 8のリンク。自動リンクの末尾に混ざった日本語などはリンク先から外す */
function hyperlinkOf(e: LinkClickEvent): { url: string; text: string } | null {
  if (e.hyperlink === null) return null;
  return { url: trimAutolinkedHyperlink(e.hyperlink, e.hyperlinkText), text: e.hyperlinkText };
}

/** クリックした位置のリンク。OSC 8のリンクを優先し、無ければ`link.rules`で平文から探す */
export function linkAtClick(
  e: LinkClickEvent,
  link: ResolvedLinkConfig,
): { url: string; text: string } | null {
  const hyperlink = hyperlinkOf(e);
  if (hyperlink) return hyperlink;
  const span = findLinkInCells(e.cells, e.col, compiledRules(link));
  return span ? { url: span.url, text: span.text } : null;
}

export interface LinkOpenHost {
  source: TabContextSource;
  /** `niwa.on("open-link")`のハンドラ。未登録はnull */
  handler: NiwaLinkHandler | null;
  /** 既定の処理（`link.open`に従って開く） */
  runDefault: (event: NiwaLinkEvent) => void;
}

/**
 * タブ`tabId`の出力の中のリンクを開く。`niwa.on("open-link")`があればそちらへ丸ごと委ね、
 * 無ければ既定の処理を行う。URLはPTY越しの出力（リモートホスト由来を含む）なので、
 * どちらへ渡す前にもスキームを検証する
 */
export function openTerminalLink(
  host: LinkOpenHost,
  tabId: TabId,
  url: string,
  text: string,
): void {
  if (!isAllowedLinkUrl(url)) {
    console.log(`[link] 許可していないスキームのリンクは開きません: ${url}`);
    return;
  }
  const event = linkEventOf(host.source, tabId, url, text);
  if (!host.handler) {
    host.runDefault(event);
    return;
  }
  Promise.resolve(host.handler(event)).catch((err: unknown) => {
    console.error(`[config] open-link handler failed: ${String(err)}`);
  });
}

/** 下線を出している端末の消し方。ポインタが別の端末へ移ったら前の端末の下線を消す */
let clearActiveHighlight: (() => void) | null = null;

export interface PaneLinksOptions {
  /** 今の`link`の設定。設定が無ければundefined（既定の修飾キーで、平文のURLは探さない） */
  link: () => ResolvedLinkConfig | undefined;
  /** リンクがクリックされた */
  onOpen: (url: string, text: string) => void;
}

/** 端末1枚ぶんの、リンクの下線の状態とTerminalPaneへ渡す受け口 */
export function createPaneLinks(options: PaneLinksOptions) {
  const highlight = signal<number[] | null>(null);
  const clear = () => {
    highlight.set(null);
    if (clearActiveHighlight === clear) clearActiveHighlight = null;
  };
  return {
    /** TerminalPaneの`linkModifier`へ渡す */
    modifier: (): string | null => options.link()?.modifier ?? null,
    /** TerminalPaneの`linkHighlight`へ渡す */
    highlight: (): number[] | null => highlight(),
    onLinkHover(e: { cells: string[]; col: number; row: number }): void {
      const link = options.link();
      const span = link ? findLinkInCells(e.cells, e.col, compiledRules(link)) : null;
      if (!span) {
        if (highlight() !== null) clear();
        return;
      }
      if (clearActiveHighlight !== clear) clearActiveHighlight?.();
      clearActiveHighlight = clear;
      const next = [e.row, span.startCol, span.endCol];
      const current = highlight();
      if (current?.every((v, i) => v === next[i])) return;
      highlight.set(next);
    },
    onLinkLeave(): void {
      if (highlight() !== null) clear();
    },
    onLinkClick(e: LinkClickEvent): void {
      const link = options.link();
      const found = link ? linkAtClick(e, link) : hyperlinkOf(e);
      if (!found) return;
      clear();
      options.onOpen(found.url, found.text);
    },
  };
}

/** タブ`tabId`の端末の`createPaneLinks`。開き方は設定（`niwa.on("open-link")`・`link.open`）に従う */
export function paneLinksOf(
  source: TabContextSource,
  config: Pick<AppConfig, "resolved"> | undefined,
  tabId: TabId,
) {
  return createPaneLinks({
    link: () => config?.resolved().link,
    onOpen: (url, text) => {
      const resolved = config?.resolved();
      if (!resolved) return;
      openTerminalLink(
        { source, handler: resolved.linkHandler, runDefault: resolved.runDefaultOpenLink },
        tabId,
        url,
        text,
      );
    },
  });
}
