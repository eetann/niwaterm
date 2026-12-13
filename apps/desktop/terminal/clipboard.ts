// 利用者の操作でクリップボードへ写す口。写したらコピー完了バッジ（COPIED）を出す。
// ターミナル上のアプリが書くもの（OSC 52）は、vimのyankなどで意識せず頻繁に起きるのでここを通さない。

import { Clipboard, signal } from "nsh";

/** バッジを出しておく時間。見落とさない程度に長く、出力の邪魔にならない程度に短く */
const COPIED_BADGE_MS = 1500;

export interface CopiedNotice {
  /** バッジの文言 */
  label: string;
  /** 写したときにフォーカスしていたウィンドウ。バッジはそこにだけ出す */
  windowId: string | null;
}

/** 最後に写した内容。消えていく途中も文言を残すため、隠すときもnullに戻さない */
export const copiedNotice = signal<CopiedNotice | null>(null);
/** バッジを見せているあいだ */
export const copiedVisible = signal(false);

let focusedWindowOf: () => string | null = () => null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;

/** 写したときのフォーカス中のウィンドウの引き方（アプリの起動時に1度渡す） */
export function setCopiedWindowSource(source: () => string | null): void {
  focusedWindowOf = source;
}

/** バッジの文言。末尾の改行は数えない（行末まで選んだときに1行多く見えるため） */
export function copiedLabelOf(text: string): string | null {
  const body = text.replace(/\n+$/u, "");
  if (body === "") return null;
  const lines = body.split("\n").length;
  return lines > 1 ? `COPIED · ${lines}行` : `COPIED · ${[...body].length}文字`;
}

/** クリップボードへ写し、フォーカス中のウィンドウにコピー完了バッジを出す */
export function copyToClipboard(text: string): void {
  void Clipboard.writeText(text);
  const label = copiedLabelOf(text);
  if (label === null) return;
  copiedNotice.set({ label, windowId: focusedWindowOf() });
  copiedVisible.set(true);
  if (hideTimer !== null) clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    hideTimer = null;
    copiedVisible.set(false);
  }, COPIED_BADGE_MS);
}
