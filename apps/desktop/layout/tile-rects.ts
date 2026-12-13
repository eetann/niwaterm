// タイルの木を、各タイルの矩形（親の左上からのpt）へ平らにする。タイルをidごとに置いたまま
// 位置と大きさだけを変えられるようにするため（分割・ズームのアニメーション）。
// 並べ方は今までのflexの入れ子と同じ: 分割は間にgapを空け、残りをratioで分ける。

import type { TileLeaf, TileNode } from "../../../src/core/tile-layout";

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
