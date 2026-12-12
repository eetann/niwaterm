// アクティブなBoardのタイルを描く。分割は比率どおりに並べ、タイルにはタブバーと、
// アクティブなタブの端末を置く。

import { computed, Text, View } from "nsh";
import { TerminalPane } from "niwaterm-native";
import type { TabId, TileLeaf, TileNode } from "../../../src/core/tile-layout";
import type { AppState } from "./app-state";

interface BoardViewProps {
  app: AppState;
  fontSize: () => number | null;
  lineHeight: () => number | null;
  /** prefixキーの後の2打目を待つ間。フォーカス中の端末は打った文字を送らない */
  holdInput: () => boolean;
  /** `holdInput`のあいだに文字・キーが打たれた */
  onHeldKey: () => void;
}

function findLeaf(node: TileNode, tileId: string): TileLeaf | null {
  if (node.kind === "leaf") return node.id === tileId ? node : null;
  return findLeaf(node.first, tileId) ?? findLeaf(node.second, tileId);
}

function TabBar(props: { app: AppState; tile: TileLeaf }) {
  const { app, tile } = props;
  return (
    <View class="flex-row h-6 bg-muted">
      <Each of={tile.tabIds}>
        {(tabId) => {
          const active = tabId() === tile.activeTabId;
          return (
            <View
              class={
                active
                  ? "px-3 justify-center bg-background border-t-2 border-primary"
                  : "px-3 justify-center"
              }
              onPress={() => app.manager.switchTab(tile.id, tabId())}
            >
              <Text class={active ? "text-xs text-foreground" : "text-xs text-muted-foreground"}>
                {app.view().tabNames[tabId()] ?? tabId()}
              </Text>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

function TileView(props: BoardViewProps & { tile: TileLeaf }) {
  const { app, tile } = props;
  const tabId: TabId = tile.activeTabId;
  const focused = computed(() => app.view().focusedTileId === tile.id);
  // セッションが起動したら（番号が変わったら）端末の部品を作り直す
  const sessionKey = computed(() => app.view().sessionIds[tabId] ?? 0);
  // 背面のタブは描かないが、PTYの起動を待っているものには前面のタブと同じ大きさを配って起動させる
  const resize = (cols: number, rows: number, cellWidth: number, cellHeight: number) => {
    app.manager.handleResize(tabId, cols, rows, cellWidth, cellHeight);
    for (const other of tile.tabIds) {
      if (other === tabId || app.view().sessionIds[other] !== null) continue;
      app.manager.handleResize(other, cols, rows, cellWidth, cellHeight);
    }
  };
  return (
    <View class={focused() ? "flex-1 border border-primary" : "flex-1 border border-border"}>
      <TabBar app={app} tile={tile} />
      <Each of={[sessionKey()]}>
        {(id) => (
          <TerminalPane
            session={id() === 0 ? null : id()}
            fontSize={props.fontSize()}
            lineHeight={props.lineHeight()}
            focus={focused()}
            holdInput={props.holdInput()}
            onHeldKey={() => props.onHeldKey()}
            onResize={(e) => resize(e.cols, e.rows, e.cellWidth, e.cellHeight)}
            onFocus={() => {
              if (app.manager.getFocusedTileId() !== tile.id) app.manager.focusTile(tile.id);
            }}
          />
        )}
      </Each>
    </View>
  );
}

/** 表示していないBoardのタイル。見えない所で同じ形に並べ、大きさが分かったらPTYを起動させる */
function MeasureTile(props: BoardViewProps & { tile: TileLeaf; pending: TabId[] }) {
  const { app, tile } = props;
  const targets = tile.tabIds.filter((id) => props.pending.includes(id));
  return (
    <View class="flex-1 border border-border">
      <TabBar app={app} tile={tile} />
      <TerminalPane
        session={null}
        fontSize={props.fontSize()}
        lineHeight={props.lineHeight()}
        focus={false}
        holdInput={false}
        onResize={(e) => {
          for (const id of targets) {
            app.manager.handleResize(id, e.cols, e.rows, e.cellWidth, e.cellHeight);
          }
        }}
      />
    </View>
  );
}

function NodeView(props: BoardViewProps & { node: TileNode; pending?: TabId[] }) {
  const { node } = props;
  if (node.kind === "leaf") {
    if (props.pending) return <MeasureTile {...props} tile={node} pending={props.pending} />;
    return <TileView {...props} tile={node} />;
  }
  const row = node.direction === "row";
  return (
    <View class="flex-1" style={{ flexDirection: row ? "row" : "column", gap: 4 }}>
      <View style={{ flexGrow: node.ratio, flexShrink: 1, flexBasis: 0 }}>
        <NodeView {...props} node={node.first} />
      </View>
      <View style={{ flexGrow: 1 - node.ratio, flexShrink: 1, flexBasis: 0 }}>
        <NodeView {...props} node={node.second} />
      </View>
    </View>
  );
}

export function BoardView(props: BoardViewProps) {
  // タイルの木が変わったときだけ組み直す（出力やフォーカスの移動では作り直さない）
  const tree = computed(
    () => {
      const v = props.app.view();
      if (!v.layout) return null;
      if (v.zoomedTileId) return findLeaf(v.layout, v.zoomedTileId) ?? v.layout;
      return v.layout;
    },
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  const pending = computed(() => props.app.view().pending, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  return (
    <View class="flex-1">
      <Each of={pending()} key={(entry) => entry.boardId}>
        {(entry) => (
          <View class="absolute inset-0 opacity-0" style={{ pointerEvents: "none" }}>
            <NodeView {...props} node={entry().layout} pending={entry().pendingTabIds} />
          </View>
        )}
      </Each>
      <Each of={[tree()]}>
        {(node) => <If when={node()}>{(n) => <NodeView {...props} node={n()} />}</If>}
      </Each>
    </View>
  );
}
