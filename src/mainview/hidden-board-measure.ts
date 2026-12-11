import type { TileId, TileLeaf, TileNode } from "../core/tile-layout";

export interface HiddenTileMeasureOptions {
  /** 測定用の要素を一時的に置く親。#tile-treeと同じ内寸になるよう#screenを渡す */
  host: HTMLElement;
  layout: TileNode;
  /** タブバーを重ね置き（高さを取らない）にするタイルか。表示中のタイルと同じ判定を渡す */
  overlayTabBar: (leaf: TileLeaf) => boolean;
  /**
   * 重ね置きでないタブバーの高さ(px)。表示中のタブバーが無く測れないときはnullを渡すと、
   * タブの並び（react/tile-tab-bar.tsxのTabsList）と同じh-7の中身を置いて高さを再現する
   */
  tabBarHeight: number | null;
}

/**
 * 画面に出ていないBoardのタイル配置を、表示中と同じクラス構成のDOMで見えない場所に組み、
 * 各タイルの.termの内寸を測る。PTYは実測cols/rowsが届くまで起動しないため、表示中でない
 * Boardのタブはこれで測らないと、Boardを開くまで起動しない。
 * 同じCSSに載せて測るので、分割比・タイルの余白・区切り線の幅は表示時と一致する。
 * ズームは考慮しない（表示時のresizeで合わせ直される）
 */
export function measureHiddenTiles(
  opts: HiddenTileMeasureOptions,
): Map<TileId, { width: number; height: number }> {
  const wrapper = document.createElement("div");
  // #screenのpadding内に#tile-treeが100%で収まるのと同じ箱を作る
  wrapper.style.cssText =
    "position:absolute;inset:0;padding:var(--tile-gap);visibility:hidden;pointer-events:none;z-index:-1;";
  const treeEl = document.createElement("div");
  treeEl.style.cssText = "width:100%;height:100%;";
  wrapper.appendChild(treeEl);

  const termElByTileId = new Map<TileId, HTMLElement>();
  treeEl.appendChild(build(opts.layout, opts, termElByTileId));
  opts.host.appendChild(wrapper);
  const result = new Map<TileId, { width: number; height: number }>();
  for (const [tileId, termEl] of termElByTileId) {
    result.set(tileId, { width: termEl.clientWidth, height: termEl.clientHeight });
  }
  wrapper.remove();
  return result;
}

function build(
  node: TileNode,
  opts: HiddenTileMeasureOptions,
  termElByTileId: Map<TileId, HTMLElement>,
): HTMLElement {
  if (node.kind === "leaf") {
    const tileEl = document.createElement("div");
    tileEl.className = "tile";
    // 重ね置きのタブバーはposition:absoluteで高さを取らないので、測定では置かなくてよい
    if (!opts.overlayTabBar(node)) {
      const tabBarEl = document.createElement("div");
      tabBarEl.className = "tab-bar";
      if (opts.tabBarHeight !== null) {
        tabBarEl.style.height = `${opts.tabBarHeight}px`;
      } else {
        const tabsListEl = document.createElement("div");
        tabsListEl.className = "h-7";
        tabBarEl.appendChild(tabsListEl);
      }
      tileEl.appendChild(tabBarEl);
    }
    const tileContentEl = document.createElement("div");
    tileContentEl.className = "tile-content";
    const tabContentEl = document.createElement("div");
    tabContentEl.className = "tab-content";
    const termEl = document.createElement("div");
    termEl.className = "term";
    tabContentEl.appendChild(termEl);
    tileContentEl.appendChild(tabContentEl);
    tileEl.appendChild(tileContentEl);
    termElByTileId.set(node.id, termEl);
    return tileEl;
  }
  const splitEl = document.createElement("div");
  splitEl.className = "split";
  splitEl.dataset["direction"] = node.direction;
  const firstEl = build(node.first, opts, termElByTileId);
  const secondEl = build(node.second, opts, termElByTileId);
  firstEl.style.flex = `${node.ratio} 0 0%`;
  secondEl.style.flex = `${1 - node.ratio} 0 0%`;
  const dividerEl = document.createElement("div");
  dividerEl.className = "divider";
  splitEl.append(firstEl, dividerEl, secondEl);
  return splitEl;
}
