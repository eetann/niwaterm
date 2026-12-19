// タイルの木を、各タイルの矩形（親の左上からのpt）へ平らにする。タイルをidごとに置いたまま
// 位置と大きさだけを変えられるようにするため（分割・ズームのアニメーション）。
// 並べ方は今までのflexの入れ子と同じ: 分割は間にgapを空け、残りをratioで分ける。

import type { TileLeaf, TileNode } from "../../../packages/core/tile-layout";

export interface TileRect {
  leaf: TileLeaf;
  x: number;
  y: number;
  width: number;
  height: number;
}

export function tileRects(node: TileNode, width: number, height: number, gap: number): TileRect[] {
  const out: TileRect[] = [];
  const walk = (n: TileNode, x: number, y: number, w: number, h: number) => {
    if (n.kind === "leaf") {
      out.push({ leaf: n, x, y, width: w, height: h });
      return;
    }
    const row = n.direction === "row";
    const total = Math.max(0, (row ? w : h) - gap);
    const first = total * n.ratio;
    const second = total - first;
    if (row) {
      walk(n.first, x, y, first, h);
      walk(n.second, x + first + gap, y, second, h);
    } else {
      walk(n.first, x, y, w, first);
      walk(n.second, x, y + first + gap, w, second);
    }
  };
  walk(node, 0, 0, width, height);
  return out;
}

/** 分割の境目（2つのタイルの間）。ドラッグで比率を変えるのに使う */
export interface SplitDivider {
  splitId: string;
  direction: "row" | "column";
  /** 分割全体の、分割の向きの始まり（親の左上から） */
  start: number;
  /** 分割全体の、分割の向きの長さ（gap込み） */
  length: number;
  /** 境目（gapの中央）の、分割の向きの位置 */
  position: number;
  /** 分割の向きと直交する範囲 */
  crossStart: number;
  crossLength: number;
}

export function splitDividers(
  node: TileNode,
  width: number,
  height: number,
  gap: number,
): SplitDivider[] {
  const out: SplitDivider[] = [];
  const walk = (n: TileNode, x: number, y: number, w: number, h: number) => {
    if (n.kind === "leaf") return;
    const row = n.direction === "row";
    const total = Math.max(0, (row ? w : h) - gap);
    const first = total * n.ratio;
    out.push({
      splitId: n.id,
      direction: row ? "row" : "column",
      start: row ? x : y,
      length: row ? w : h,
      position: (row ? x : y) + first + gap / 2,
      crossStart: row ? y : x,
      crossLength: row ? h : w,
    });
    if (row) {
      walk(n.first, x, y, first, h);
      walk(n.second, x + first + gap, y, total - first, h);
    } else {
      walk(n.first, x, y, w, first);
      walk(n.second, x, y + first + gap, w, total - first);
    }
  };
  walk(node, 0, 0, width, height);
  return out;
}

/** 境目を、分割の向きの位置`position`へ動かしたときの比率 */
export function ratioAtDivider(divider: SplitDivider, position: number, gap: number): number {
  const total = divider.length - gap;
  if (total <= 0) return 0.5;
  return (position - gap / 2 - divider.start) / total;
}
