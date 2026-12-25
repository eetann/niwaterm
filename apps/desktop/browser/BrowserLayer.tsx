// ブラウザタブのWebViewを、タイルの木から切り離して1枚の層に置く。タイルの木はBoardの切り替えや
// 分割のたびに組み直されるので、その中にWebViewを置くとページが読み込み直され、入力中の内容や
// スクロール位置が消える。タイルの側は表示する場所（BrowserSlot）を測って知らせるだけにし、
// WebViewはこの層で、タブが閉じられるまで作り直さずに持ち続ける。

import { cleanup, computed, effect, signal, untracked, View, type ViewRef } from "nsh";
import type { TabId } from "../../../packages/core/tile-layout";
import type { AppConfig } from "../config/app-config";
import type { AppState } from "../layout/app-state";
import { type BrowserKeySink, BrowserTab } from "./BrowserTab";

/** ウィンドウの中での矩形（ルートのビューの左上から） */
interface PageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Placement {
  rect: PageRect;
  /** 知らせたBrowserSlot。組み直しで新旧のスロットが重なったとき、古い方の後始末で消さないため */
  owner: symbol;
}

export interface BrowserLayerState {
  place(tabId: TabId, owner: symbol, rect: PageRect): void;
  clear(tabId: TabId, owner: symbol): void;
  placements(): Readonly<Record<TabId, Placement>>;
}

export function createBrowserLayerState(): BrowserLayerState {
  const placements = signal<Record<TabId, Placement>>({});
  return {
    place(tabId, owner, rect) {
      const current = untracked(placements)[tabId];
      if (
        current?.owner === owner &&
        current.rect.x === rect.x &&
        current.rect.y === rect.y &&
        current.rect.width === rect.width &&
        current.rect.height === rect.height
      ) {
        return;
      }
      placements.set({ ...untracked(placements), [tabId]: { rect, owner } });
    },
    clear(tabId, owner) {
      const current = untracked(placements);
      if (current[tabId]?.owner !== owner) return;
      const { [tabId]: _removed, ...rest } = current;
      placements.set(rest);
    },
    placements: () => placements(),
  };
}

/** refで受け取ったビューの控えと、そのウィンドウの中での矩形の測り方 */
function createMeasuredNode() {
  let node: ViewRef | null = null;
  return {
    attach(n: ViewRef | null) {
      node = n;
    },
    measure: () => pageRectOf(node),
  };
}

async function pageRectOf(node: ViewRef | null): Promise<PageRect | null> {
  const m = await node?.measure();
  if (!m) return null;
  return {
    x: m.pagePosition.x,
    y: m.pagePosition.y,
    width: m.bounds.size.width,
    height: m.bounds.size.height,
  };
}

/** タイルの中の、ブラウザタブを見せる場所。測った位置を層へ知らせる */
export function BrowserSlot(props: { app: AppState; layer: BrowserLayerState; tabId: TabId }) {
  const owner = Symbol(props.tabId);
  const node = createMeasuredNode();
  const alive = signal(true);
  const measure = () => {
    void node.measure().then((rect) => {
      if (untracked(alive) && rect) props.layer.place(props.tabId, owner, rect);
    });
  };
  // 自分の大きさが変わらなくても、周りの組み替えで位置だけ動くことがあるので、状態が変わるたびに測り直す
  effect(() => {
    props.app.view();
    measure();
  });
  cleanup(() => {
    alive.set(false);
    props.layer.clear(props.tabId, owner);
  });
  return (
    <View
      class="absolute inset-0"
      ref={(n) => {
        node.attach(n);
        measure();
      }}
      onLayout={() => measure()}
    />
  );
}

/**
 * このウィンドウで開いたブラウザタブを持ち続ける層。一度表示したタブ（今のBoardのタブは背面のものも）を
 * 置き、閉じられたら外す。置き場所の知らせが無いタブは隠しておく
 */
export function BrowserLayer(props: {
  app: AppState;
  config: AppConfig;
  layer: BrowserLayerState;
  keys?: BrowserKeySink | undefined;
}) {
  const { app, config, layer } = props;
  const kept = computed<Record<TabId, string>>((previous) => {
    const urls = app.view().browserUrls;
    const current = previous ?? {};
    const next: Record<TabId, string> = {};
    let changed = false;
    for (const [tabId, url] of Object.entries(current)) {
      if (app.manager.locateBrowserTab(tabId)) next[tabId] = url;
      else changed = true;
    }
    for (const [tabId, url] of Object.entries(urls)) {
      if (next[tabId] === undefined) {
        next[tabId] = url;
        changed = true;
      }
    }
    // 変わらなければ前の値を返し、読む側を回し直さない
    return changed ? next : current;
  });
  const tabIds = computed(() => Object.keys(kept()), { equals: (a, b) => a.join() === b.join() });
  const origin = signal({ x: 0, y: 0 });
  const node = createMeasuredNode();
  const measure = () => {
    void node.measure().then((rect) => {
      if (rect) origin.set({ x: rect.x, y: rect.y });
    });
  };
  return (
    <View
      class="absolute inset-0"
      style={{ pointerEvents: "box-none" }}
      ref={(n) => {
        node.attach(n);
        measure();
      }}
      onLayout={() => measure()}
    >
      <Each of={tabIds()}>
        {(id) => {
          const placement = () => layer.placements()[id()];
          return (
            <View
              class="absolute"
              style={(() => {
                const p = placement();
                if (!p) return { left: 0, top: 0, width: 0, height: 0 };
                return {
                  left: p.rect.x - origin().x,
                  top: p.rect.y - origin().y,
                  width: p.rect.width,
                  height: p.rect.height,
                };
              })()}
            >
              <BrowserTab
                app={app}
                config={config}
                tabId={id()}
                url={untracked(kept)[id()] ?? ""}
                visible={placement() !== undefined}
                keys={props.keys}
                toolbar
                onPageFocus={() => {
                  const tileId = app.manager.locateBrowserTab(id())?.tileId;
                  if (tileId && app.manager.getFocusedTileId() !== tileId) {
                    app.manager.focusTile(tileId);
                  }
                }}
              />
            </View>
          );
        }}
      </Each>
    </View>
  );
}
