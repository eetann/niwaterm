// vimiumのfヒント相当のジャンプ。nshには要素の位置を測る手段が無いので、ラベルは
// ジャンプ先の部品（タイル・タブ・サイドバーの行）がそれぞれ自分の上に`HintLabel`で重ねて出す。
// ここは「どのidにどのラベルを配ったか」と打鍵での絞り込みだけを持つ。

import { keymap, signal, Text, untracked, View } from "nsh";
import { assignHintLabels, HINT_CHARS, matchHintInput } from "../../../packages/core/hint-labels";
import { listLeaves } from "../../../packages/core/tile-layout";
import type { AppState } from "../layout/app-state";

export interface HintTarget {
  /** `HintLabel`のidと揃える（`tile:<id>`・`tab:<id>`・`workspace:<id>`・`board:<id>`・`popup:<id>`） */
  id: string;
  jump(): void;
}

const labels = signal<Readonly<Record<string, string>>>({});
const typed = signal("");
const jumps = new Map<string, () => void>();

export function hintActive(): boolean {
  return Object.keys(labels()).length > 0;
}

export function exitHints(): void {
  jumps.clear();
  typed.set("");
  labels.set({});
}

/** ラベルを配ってヒントへ入る。対象が無ければ入らずfalse */
export function enterHints(targets: HintTarget[]): boolean {
  exitHints();
  const assigned = assignHintLabels(targets.length);
  if (assigned.length === 0) return false;
  const next: Record<string, string> = {};
  for (const [index, target] of targets.entries()) {
    const label = assigned[index] as string;
    next[target.id] = label;
    jumps.set(label, target.jump);
  }
  labels.set(next);
  return true;
}

/** ヒント中に1文字打った。どのラベルにも繋がらなければ抜ける */
export function typeHint(ch: string): void {
  const next = untracked(typed) + ch;
  const match = matchHintInput(jumps.keys(), next);
  if (match.kind === "pending") {
    typed.set(next);
    return;
  }
  const jump = match.kind === "exact" ? jumps.get(match.label) : undefined;
  exitHints();
  jump?.();
}

export function backspaceHint(): void {
  const current = untracked(typed);
  if (current === "") exitHints();
  else typed.set(current.slice(0, -1));
}

/** 修飾キーと組み合わせたらヒントを抜けるキー。nshは割り当てたキーしか知らせないので、打ちそうなものを並べる */
const EXIT_BASE_KEYS = [
  ..."abcdefghijklmnopqrstuvwxyz0123456789",
  ..."[]\\;',./`",
  "minus",
  "plus",
  "enter",
  "tab",
  "space",
  "up",
  "down",
  "left",
  "right",
];
const EXIT_MODIFIERS = ["ctrl", "alt", "cmd"];
/** 修飾キー無しでもヒントを抜ける、文字を打たないキー */
const EXIT_NAMED_KEYS = ["enter", "tab", "space", "up", "down", "left", "right"];

/**
 * ヒント中だけ、ラベルの文字・Esc・Backspaceを割り当てる。ラベルに使わない文字は
 * 割り当てないので、打っても何も起きない（端末へも送らない。BoardViewがヒント中は入力を止める）。
 * 修飾キー付きの打鍵と文字を打たないキーは絞り込みではないので、ヒントを抜ける。
 * その打鍵自体は捨てる（prefixキーなどが意図せず二重に効くのを避けるため）
 */
export function bindHintKeys(): () => void {
  const offs: (() => void)[] = [];
  const bind = (keystroke: string, fn: () => void) => {
    try {
      offs.push(keymap.bind(keystroke, fn, { when: "always", overFocused: true }));
    } catch {
      // OSが持っていて割り当てられないキー（macOSのCmd+Q等）は、そのまま本来の操作に任せる
    }
  };
  for (const ch of HINT_CHARS) bind(ch, () => typeHint(ch));
  bind("escape", exitHints);
  bind("backspace", backspaceHint);
  for (const key of EXIT_NAMED_KEYS) bind(key, exitHints);
  for (const mod of EXIT_MODIFIERS) {
    for (const key of EXIT_BASE_KEYS) bind(`${mod}+${key}`, exitHints);
  }
  return () => {
    for (const off of offs) off();
  };
}

/** ジャンプ先の部品の上に重ねるラベル。`center`ならタイルのように面の中央、そうでなければ左上の角 */
export function HintLabel(props: { id: string; center?: boolean }) {
  const label = () => labels()[props.id];
  const shown = () => {
    const l = label();
    return l !== undefined && l.startsWith(typed()) ? l : null;
  };
  // タイル中央のラベルは端末の文字に埋もれやすいので、角のラベルより一回り大きくする
  const textClass = `font-mono font-semibold ${props.center ? "text-xl" : "text-sm"}`;
  return (
    <If when={shown()}>
      {(l) => (
        <View
          testID={`hint-${props.id}`}
          class={
            props.center
              ? "absolute inset-0 items-center justify-center"
              : "absolute left-0.5 top-0.5"
          }
          style={{ pointerEvents: "none" }}
        >
          <View
            class={
              props.center
                ? "flex-row rounded-md bg-primary px-2 py-0.5 shadow-md"
                : "flex-row rounded-sm bg-primary px-1 shadow-md"
            }
          >
            <Text class={`${textClass} text-primary-foreground/50`}>{typed()}</Text>
            <Text class={`${textClass} text-primary-foreground`}>{l().slice(typed().length)}</Text>
          </View>
        </View>
      )}
    </If>
  );
}

export interface HintSources {
  app: AppState;
  sidebarVisible: () => boolean;
}

/**
 * アクティブBoardのタイル・タブと、サイドバーの行をジャンプ先に並べる。ブラウザタブを出しているタイルは
 * ネイティブのWebViewが手前に描かれてラベルが見えないため、タブバー側のラベルで代わりにする
 */
export function collectHintTargets(sources: HintSources): HintTarget[] {
  const { app } = sources;
  const m = app.manager;
  const v = app.view();
  const targets: HintTarget[] = [];
  if (!v.popup?.visible && v.layout) {
    const leaves = listLeaves(v.layout).filter(
      (leaf) => v.zoomedTileId === null || leaf.id === v.zoomedTileId,
    );
    for (const leaf of leaves) {
      const browserActive = v.browserUrls[leaf.activeTabId] !== undefined;
      if (!browserActive) {
        targets.push({
          id: `tile:${leaf.id}`,
          jump: () => m.focusTile(leaf.id),
        });
      }
      // タブが1つだけなら、タブのラベルはタイルのラベルと行き先が同じ
      if (leaf.tabIds.length < 2 && !browserActive) continue;
      for (const tabId of leaf.tabIds) {
        targets.push({
          id: `tab:${tabId}`,
          jump: () => {
            m.switchTab(leaf.id, tabId);
            m.focusTile(leaf.id);
          },
        });
      }
    }
  }
  if (sources.sidebarVisible()) {
    for (const ws of v.workspaces) {
      const wsId = ws.workspaceId;
      targets.push({ id: `workspace:${wsId}`, jump: () => m.switchWorkspace(wsId) });
      for (const board of ws.boards) {
        targets.push({
          id: `board:${board.boardId}`,
          jump: () => {
            m.switchWorkspace(wsId);
            m.switchBoard(board.boardId);
          },
        });
      }
      const popup = ws.popup;
      if (popup) {
        targets.push({
          id: `popup:${wsId}`,
          jump: () => {
            m.switchWorkspace(wsId);
            if (!popup.visible) m.togglePopupVisibility();
          },
        });
      }
    }
  }
  return targets;
}
