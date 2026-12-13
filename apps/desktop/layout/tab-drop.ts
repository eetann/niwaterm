// タブをドラッグして落とす先。タイルの中央へ落とすとそのタイルへ移り、端の帯へ落とすとその向きに分割する
// （判定はElectrobun版と同じsrc/core/tile-drop-zone.ts）。タブバーの上は常に中央として扱う。

import { type AnimatedValue, type Point, signal, untracked } from "nsh";
import { resolveTileDropZone, type TileDropZone } from "../../../src/core/tile-drop-zone";
import { createPanWatcher } from "../ui/pointer-drag";
import type { TileRect } from "./tile-rects";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TabDropTarget {
  tileId: string;
  zone: TileDropZone;
  /** 落とすとどこを占めるかの目安として塗る範囲（タイル領域の左上から） */
  highlight: Rect;
}

/**
 * タイル領域の中の点`point`に落としたときの落とし先。どのタイルにも載っていなければnull。
 * `tabBarHeight`はタイルの上端からタブバーの下端まで（タブバーを重ね置きにしたタイルは0）
 */
export function tabDropTarget(
  rects: readonly TileRect[],
  point: { x: number; y: number },
  tabBarHeight: (rect: TileRect) => number,
): TabDropTarget | null {
  const rect = rects.find(
    (r) => point.x >= r.x && point.x < r.x + r.width && point.y >= r.y && point.y < r.y + r.height,
  );
  if (!rect) return null;
  const local = { x: point.x - rect.x, y: point.y - rect.y };
  // タブバーはタイルの高さのごく一部なので、端の帯の判定に入れると上への分割になってしまう
  const zone =
    local.y < tabBarHeight(rect)
      ? "center"
      : resolveTileDropZone(local.x, local.y, { width: rect.width, height: rect.height });
  return { tileId: rect.leaf.id, zone, highlight: highlightOf(rect, zone) };
}

function highlightOf(rect: TileRect, zone: TileDropZone): Rect {
  const { x, y, width, height } = rect;
  switch (zone) {
    case "left":
      return { x, y, width: width / 2, height };
    case "right":
      return { x: x + width / 2, y, width: width / 2, height };
    case "top":
      return { x, y, width, height: height / 2 };
    case "bottom":
      return { x, y: y + height / 2, width, height: height / 2 };
    case "center":
      return { x, y, width, height };
  }
}

/** 最後に分かった点の控え（タイル領域の画面上の左上） */
export function createPointMemo() {
  let point: Point | null = null;
  return {
    set(x: number, y: number): void {
      point = { x, y };
    },
    get: (): Point | null => point,
  };
}

export interface TabDragOptions {
  /** タイルの位置（タイル領域の左上から） */
  rects: () => readonly TileRect[];
  tabBarHeight: (rect: TileRect) => number;
  /** タイル領域の画面上の左上。まだ分からなければnull（そのドラッグは落とし先を持たない） */
  areaOrigin: () => Point | null;
  onDrop(fromTileId: string, tabId: string, target: TabDropTarget): void;
}

/** タブのドラッグ1つ分。ドラッグ中は落とし先（`target`）を追い、離したら`onDrop`を呼ぶ */
export function createTabDrag(options: TabDragOptions) {
  const target = signal<TabDropTarget | null>(null, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  const watchX = createPanWatcher();
  const watchY = createPanWatcher();
  // 押した位置（タイル領域の座標）と、ここまでの移動量
  let start: Point | null = null;
  let moved = { x: 0, y: 0 };
  const targetAt = (dx: number, dy: number): TabDropTarget | null =>
    start
      ? tabDropTarget(
          untracked(options.rects),
          { x: start.x + dx, y: start.y + dy },
          options.tabBarHeight,
        )
      : null;
  return {
    target: (): TabDropTarget | null => target(),
    start(origin: Point, dx: AnimatedValue, dy: AnimatedValue): void {
      const area = options.areaOrigin();
      start = area ? { x: origin.x - area.x, y: origin.y - area.y } : null;
      moved = { x: 0, y: 0 };
      target.set(null);
      watchX.start(dx, (x) => {
        moved = { ...moved, x };
        target.set(targetAt(moved.x, moved.y));
      });
      watchY.start(dy, (y) => {
        moved = { ...moved, y };
        target.set(targetAt(moved.x, moved.y));
      });
    },
    end(fromTileId: string, tabId: string, translation: Point | null): void {
      watchX.stop();
      watchY.stop();
      const dropped = translation ? targetAt(translation.x, translation.y) : null;
      start = null;
      target.set(null);
      if (dropped) options.onDrop(fromTileId, tabId, dropped);
    },
  };
}
