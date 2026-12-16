// 描画済み画面のテキストから、指定した桁に乗っているリンクを引き当てる。
//
// .termのHTMLへ<a>を埋め込むのではなく、描画結果のテキストへ正規表現を当てて桁の範囲を出す方式を
// 採る（OSC 8ハイパーリンクはフォーマッタが<a>として出力するので別経路）。出力のたびに
// innerHTMLごと差し替わる描画方式では、埋め込んだ要素はその場で作り直されてしまうため、
// 位置の情報だけをこちらで持ちオーバーレイとして重ねる（copy-overlayと同じ発想）。

import { type ResolvedLinkRule, WIDE_CHAR_CLASS } from "@niwaterm/config";
import { splitCells } from "./wide-char";

export interface CompiledLinkRule {
  /** gフラグ付きの正規表現。execを繰り返して行内の全マッチを列挙する */
  re: RegExp;
  format: string;
}

export interface LinkSpan {
  /** formatを適用した後の、実際に開くURL */
  url: string;
  /** 画面上でマッチした文字列そのもの */
  text: string;
  /** 画面上での開始桁 */
  startCol: number;
  /** 画面上での終了桁（この桁は含まない） */
  endCol: number;
}

/**
 * RPCで届いたsource/flagsをRegExpへ戻す。ユーザー設定由来の不正なパターンはここで落とし、
 * 残りのルールだけで動かす（1件の書き損じで全リンクが死なないようにするため）
 */
export function compileLinkRules(rules: ResolvedLinkRule[]): CompiledLinkRule[] {
  const compiled: CompiledLinkRule[] = [];
  for (const rule of rules) {
    try {
      compiled.push({ re: new RegExp(rule.source, `${rule.flags}g`), format: rule.format });
    } catch (e) {
      console.log(`[mainview] invalid link rule: /${rule.source}/${rule.flags} (${String(e)})`);
    }
  }
  return compiled;
}

/**
 * 文字列のUTF-16インデックスごとの開始桁。全角文字は2桁を占めるため、文字数と桁数は一致しない
 * （末尾の要素は行全体の桁数）
 */
function columnByIndex(line: string): number[] {
  const cols: number[] = Array.from({ length: line.length + 1 }, () => 0);
  let index = 0;
  let col = 0;
  for (const { text, width } of splitCells(line)) {
    // セル内の後続の文字（サロゲートペアの後半・結合文字・ZWJ連結の残り）も先頭と同じ桁にしておく
    // （添字が欠けると以降の参照がundefinedになるため埋める）
    for (let k = 0; k < text.length; k++) cols[index + k] = col;
    index += text.length;
    col += width;
  }
  cols[line.length] = col;
  return cols;
}

/** マッチからURLを組み立てる。$0がマッチ全体、$1以降がキャプチャ（未参加のグループは空文字列） */
export function applyLinkFormat(format: string, match: RegExpExecArray): string {
  return format.replace(/\$(\d)/g, (_, digit: string) => match[Number(digit)] ?? "");
}

/**
 * line（1行分の画面テキスト）のcol桁に乗っているリンクを返す。どのルールにも当たらなければnull。
 * ルールは配列の順で試し、最初に見つかったものを返す
 */
export function findLinkAt(line: string, col: number, rules: CompiledLinkRule[]): LinkSpan | null {
  if (col < 0 || line === "") return null;
  return findLinkByColumns(line, columnByIndex(line), col, rules);
}

/**
 * 桁ごとのセルの文字（cells[桁]）から、col桁に乗っているリンクを返す。全角文字の右半分のように
 * 文字を持たない桁は空文字列で渡す。セルの区切りを呼び出し側が知っているときに使い、
 * 文字列から桁を数え直さない（数え方が描画側とずれると下線とクリックの位置が食い違うため）
 */
export function findLinkInCells(
  cells: readonly string[],
  col: number,
  rules: CompiledLinkRule[],
): LinkSpan | null {
  if (col < 0 || cells.length === 0) return null;
  const cols: number[] = [];
  cells.forEach((text, c) => {
    for (let k = 0; k < text.length; k++) cols.push(c);
  });
  cols.push(cells.length);
  return findLinkByColumns(cells.join(""), cols, col, rules);
}

/** cols[i]は文字列のUTF-16インデックスiの開始桁（末尾の要素は行全体の桁数） */
function findLinkByColumns(
  line: string,
  cols: readonly number[],
  col: number,
  rules: CompiledLinkRule[],
): LinkSpan | null {
  for (const { re, format } of rules) {
    re.lastIndex = 0;
    for (let match = re.exec(line); match !== null; match = re.exec(line)) {
      // 空マッチはlastIndexが進まず無限ループになる。1文字送って次を探す
      if (match[0] === "") {
        re.lastIndex++;
        continue;
      }
      const startCol = cols[match.index] as number;
      const endCol = cols[match.index + match[0].length] as number;
      if (col >= startCol && col < endCol) {
        return { url: applyLinkFormat(format, match), text: match[0], startCol, endCol };
      }
      // マッチの開始桁がクリック位置を追い越したら、この行にこれ以上候補は無い
      if (startCol > col) break;
    }
  }
  return null;
}

const WIDE_CHAR = new RegExp(`^[${WIDE_CHAR_CLASS}]`);

/** UTF-8の先頭バイトから、その文字のバイト数を返す。先頭バイトになれない値は1 */
function utf8Length(lead: number): number {
  if (lead >= 0xf0) return 4;
  if (lead >= 0xe0) return 3;
  if (lead >= 0xc0) return 2;
  return 1;
}

/**
 * url（生の文字のままでも、パーセントエンコード済みでもよい）で最初に全角の文字が現れる位置。
 * 無ければ-1
 */
function firstWideCharIndex(url: string): number {
  let i = 0;
  while (i < url.length) {
    if (url[i] === "%" && /^%[0-9a-f]{2}/i.test(url.slice(i, i + 3))) {
      const width = utf8Length(Number.parseInt(url.slice(i + 1, i + 3), 16)) * 3;
      let decoded = "";
      try {
        decoded = decodeURIComponent(url.slice(i, i + width));
      } catch {
        // 不正なエンコードは1バイトぶん送って続きを見る
        i += 3;
        continue;
      }
      if (WIDE_CHAR.test(decoded)) return i;
      i += width;
      continue;
    }
    if (WIDE_CHAR.test(url.slice(i, i + 1))) return i;
    i++;
  }
  return -1;
}

function safeDecodeURI(url: string): string {
  try {
    return decodeURI(url);
  } catch {
    return url;
  }
}

/**
 * OSC 8のリンク先から、URLの直後に続いた全角の文字以降を外す。表示中の文字列がリンク先の一部
 * （URLをそのまま見せている自動リンク）のときだけ外す。Claude Codeなどアプリ側の自動リンク判定は
 * 「https://example.comを参照」の「を参照」までリンク先へ含め、パーセントエンコードして出してくることが
 * あるため。`[説明](https://...)`のように別の文字列を見せている明示的なリンクは、書かれたリンク先を
 * 信じて触らない
 */
export function trimAutolinkedHyperlink(url: string, text: string): string {
  if (text === "" || !(url.includes(text) || safeDecodeURI(url).includes(text))) return url;
  const index = firstWideCharIndex(url);
  // 平文の判定と同じく、全角の文字の手前に残った句読点もURLへ含めない
  return index > 0 ? url.slice(0, index).replace(/[.,;:!?]+$/, "") : url;
}
