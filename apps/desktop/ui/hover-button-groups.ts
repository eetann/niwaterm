// 同じ位置のホバーボタンを、1つの取っ手（または帯）と1枚の枠へまとめる

import type {
  HoverButtonPosition,
  ResolvedHoverButtonConfig,
  ResolvedHoverButtonHandle,
} from "@niwaterm/config";

/** 1つの取っ手・帯と、それで開く枠に並べるボタン */
export interface HoverButtonGroup {
  /** 位置と開き方で決まる識別子 */
  key: string;
  position: HoverButtonPosition;
  /** 代表の取っ手。nullなら帯で開く */
  handle: ResolvedHoverButtonHandle | null;
  /** 帯の太さ(px)。まとめたボタンのうち最も太いもの */
  trigger: number;
  /** 取っ手・帯で開いたときに並べるボタン。設定に並べた順 */
  buttons: ResolvedHoverButtonConfig[];
  /**
   * `niwa tab hover reveal`で開いたときに並べるボタン（その位置の全部）。同じ位置の
   * もう一方のグループが受け持つときはnull
   */
  revealButtons: ResolvedHoverButtonConfig[] | null;
}

/**
 * 位置ごとに、取っ手ありのボタンと取っ手なしのボタンをそれぞれ1グループへまとめる。
 * 取っ手は設定で先に並べたボタンのものを代表にする。開き方の違うボタンは混ぜず、
 * CLIで開いたときだけ両方を並べる（取っ手のグループがあればそちらで出す）
 */
export function groupHoverButtons(buttons: ResolvedHoverButtonConfig[]): HoverButtonGroup[] {
  const groups = new Map<string, HoverButtonGroup>();
  for (const button of buttons) {
    const key = `${button.position}:${button.handle ? "handle" : "strip"}`;
    const group = groups.get(key);
    if (group) {
      group.buttons.push(button);
      group.trigger = Math.max(group.trigger, button.trigger);
      continue;
    }
    groups.set(key, {
      key,
      position: button.position,
      handle: button.handle,
      trigger: button.trigger,
      buttons: [button],
      revealButtons: null,
    });
  }
  const result = [...groups.values()];
  for (const group of result) {
    const handleGroup = groups.get(`${group.position}:handle`);
    if (handleGroup !== undefined && handleGroup !== group) continue;
    group.revealButtons = buttons.filter((b) => b.position === group.position);
  }
  return result;
}
