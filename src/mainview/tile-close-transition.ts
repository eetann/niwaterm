import { findNode, type TileNode, type TileSplit } from "../bun/tile-layout";

/** タイルが閉じて畳まれたsplit。閉じる前の姿と、閉じたタイルがどちら側にいたか */
export interface CollapsedSplit {
  split: TileSplit;
  closedSide: "first" | "second";
}

function otherSide(side: "first" | "second"): "first" | "second" {
  return side === "first" ? "second" : "first";
}

/**
 * prevからnextへの変化が「タイルを1つ閉じ、その親splitが残った側に置き換わった」ものなら、
 * 畳まれたsplitを返す。それ以外の変化（分割・タブの移動・入れ替えなど）ならnull。
 * 残った側の中身の変化は問わない
 */
export function findCollapsedSplit(prev: TileNode, next: TileNode): CollapsedSplit | null {
  if (prev.kind !== "split") return null;
  for (const closedSide of ["first", "second"] as const) {
    const closed = prev[closedSide];
    const kept = prev[otherSide(closedSide)];
    if (
      closed.kind === "leaf" &&
      kept.id === next.id &&
      findNode(next, closed.id) === undefined &&
      findNode(next, prev.id) === undefined
    ) {
      return { split: prev, closedSide };
    }
  }
  if (next.kind !== "split" || next.id !== prev.id) return null;
  return findCollapsedSplit(prev.first, next.first) ?? findCollapsedSplit(prev.second, next.second);
}

/**
 * nextの中の残った側を、畳まれる前のsplitで包み直した木を返す。閉じたタイルを縮めきるまで
 * DOMに残しておくための描画用の木で、残った側の中身はnextのものを使う。
 * 残った側がnextに無ければnull
 */
export function keepCollapsedSplit(next: TileNode, collapsed: CollapsedSplit): TileNode | null {
  const keptSide = otherSide(collapsed.closedSide);
  const keptId = collapsed.split[keptSide].id;
  if (findNode(next, keptId) === undefined) return null;
  const wrap = (node: TileNode): TileNode => {
    if (node.id === keptId) return { ...collapsed.split, [keptSide]: node };
    if (node.kind === "leaf") return node;
    return { ...node, first: wrap(node.first), second: wrap(node.second) };
  };
  return wrap(next);
}
