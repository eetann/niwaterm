// アクティブなBoardのタイルを描く。分割は比率どおりに並べ、タイルにはタブバーと、
// アクティブなタブの端末を置く。

import type { ShellProfile } from "@niwaterm/config";
import { computed, effect, signal, Text, untracked, View } from "nsh";
import { Dialog, Input } from "nsh/base";
import { TerminalPane } from "niwaterm-native";
import type { TabId, TileLeaf, TileNode } from "../../../src/core/tile-layout";
import type { AppState } from "./app-state";
import { PopupView } from "./PopupView";
import { TabBar } from "./TabBar";
import { BrowserTab } from "../browser/BrowserTab";
import type { AppConfig } from "../config/app-config";

interface BoardViewProps {
  app: AppState;
  fontSize: () => number | null;
  lineHeight: () => number | null;
  /** prefixキーの後の2打目を待つ間。フォーカス中の端末は打った文字を送らない */
  holdInput: () => boolean;
  /** `holdInput`のあいだに文字・キーが打たれた */
  onHeldKey: () => void;
  /** 設定。ブラウザタブ（カスタムビュー）を描くのに使う。省略時はブラウザタブを描かない */
  config?: AppConfig;
  /** 新しいタブのシェルの選択肢。省略時は既定のシェルだけ */
  shellProfiles?: () => ShellProfile[];
  /** 名前を変えるよう頼まれたタブ（キーバインドのrename-tab）。入力欄を開いたらnullへ戻す */
  renameRequest?: { (): TabId | null; set(value: TabId | null): void };
}

/** BoardViewの中の部品へ配るもの */
interface TileProps extends BoardViewProps {
  onRename(tabId: TabId, current: string): void;
  /** フォーカス中のタイルの端末へ入力を戻す */
  onRefocus(): void;
  /** 端末へ入力を戻している最中。いったんfalseにしてから戻すため */
  refocusing: () => boolean;
  /** ポップアップを出している間。タイルの端末は入力を受けない */
  popupVisible: () => boolean;
}

function findLeaf(node: TileNode, tileId: string): TileLeaf | null {
  if (node.kind === "leaf") return node.id === tileId ? node : null;
  return findLeaf(node.first, tileId) ?? findLeaf(node.second, tileId);
}

function TileView(props: TileProps & { tile: TileLeaf }) {
  const { app, tile } = props;
  const tabId: TabId = tile.activeTabId;
  const focused = computed(() => app.view().focusedTileId === tile.id);
  // セッションが起動したら（番号が変わったら）端末の部品を作り直す
  const sessionKey = computed(() => app.view().sessionIds[tabId] ?? 0);
  // タイルのブラウザタブ。CLIから中身を読めるよう、前面でないものも隠して描いておく
  const browserTabIds = computed(
    () => tile.tabIds.filter((id) => app.view().browserUrls[id] !== undefined),
    { equals: (a, b) => a.join() === b.join() },
  );
  const browserActive = () => app.view().browserUrls[tabId] !== undefined;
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
      <TabBar
        app={app}
        tile={tile}
        shellProfiles={() => props.shellProfiles?.() ?? []}
        browserUrl={
          props.config
            ? () => props.config?.resolved().browser.defaultUrl ?? "about:blank"
            : undefined
        }
        onRename={(tabId, current) => props.onRename(tabId, current)}
        onRefocus={() => props.onRefocus()}
      />
      <View class="flex-1">
        <Each of={[sessionKey()]}>
          {(id) => (
            <TerminalPane
              session={id() === 0 ? null : id()}
              fontSize={props.fontSize()}
              lineHeight={props.lineHeight()}
              focus={focused() && !props.refocusing() && !props.popupVisible() && !browserActive()}
              holdInput={props.holdInput()}
              onHeldKey={() => props.onHeldKey()}
              onResize={(e) => resize(e.cols, e.rows, e.cellWidth, e.cellHeight)}
              onFocus={() => {
                if (app.manager.getFocusedTileId() !== tile.id) app.manager.focusTile(tile.id);
              }}
            />
          )}
        </Each>
        <If when={props.config}>
          {(config) => (
            <Each of={browserTabIds()}>
              {(id) => (
                <BrowserTab
                  app={app}
                  config={config()}
                  tabId={id()}
                  url={untracked(() => app.view().browserUrls[id()] ?? "")}
                  visible={id() === tabId}
                />
              )}
            </Each>
          )}
        </If>
      </View>
    </View>
  );
}

/** 表示していないBoardのタイル。見えない所で同じ形に並べ、大きさが分かったらPTYを起動させる */
function MeasureTile(props: TileProps & { tile: TileLeaf; pending: TabId[] }) {
  const { app, tile } = props;
  const targets = tile.tabIds.filter((id) => props.pending.includes(id));
  return (
    <View class="flex-1 border border-border">
      {/* タブバーと同じ高さを空け、端末の部分の大きさを表示中のタイルと揃える */}
      <View class="h-6" />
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

function NodeView(props: TileProps & { node: TileNode; pending?: TabId[] }) {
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
  // 名前を変えているタブ。入力欄の中身はnameに持つ
  const renaming = signal<{ tabId: TabId; name: string } | null>(null);
  // 端末の入力欄はfocusがfalseからtrueになったときにフォーカスを取るので、いったん外してから戻す
  const refocusing = signal(false);
  const refocus = () => {
    refocusing.set(true);
    setTimeout(() => refocusing.set(false), 0);
  };
  const closeRename = (commit: boolean) => {
    const current = renaming();
    renaming.set(null);
    if (commit && current) props.app.manager.setTabName(current.tabId, current.name.trim());
    refocus();
  };
  const tileProps: TileProps = {
    ...props,
    onRename: (tabId, current) => renaming.set({ tabId, name: current }),
    onRefocus: refocus,
    refocusing,
    popupVisible: () => props.app.view().popup?.visible === true,
  };
  effect(() => {
    const tabId = props.renameRequest?.();
    if (!tabId) return;
    // ウィンドウごとにBoardViewがあるので、そのタブを持つウィンドウだけが開く
    const owns = untracked(
      () => props.app.manager.hasTab(tabId) || props.app.manager.locateBrowserTab(tabId) !== null,
    );
    if (!owns) return;
    untracked(() => {
      renaming.set({ tabId, name: props.app.view().tabNames[tabId] ?? tabId });
      props.renameRequest?.set(null);
    });
  });
  return (
    <View class="flex-1">
      <Each of={pending()} key={(entry) => entry.boardId}>
        {(entry) => (
          <View class="absolute inset-0 opacity-0" style={{ pointerEvents: "none" }}>
            <NodeView {...tileProps} node={entry().layout} pending={entry().pendingTabIds} />
          </View>
        )}
      </Each>
      <Each of={[tree()]}>
        {(node) => <If when={node()}>{(n) => <NodeView {...tileProps} node={n()} />}</If>}
      </Each>
      <PopupView
        app={props.app}
        fontSize={props.fontSize}
        lineHeight={props.lineHeight}
        holdInput={props.holdInput}
        onHeldKey={props.onHeldKey}
        refocusing={refocusing}
      />
      <If when={renaming()}>
        {(target) => (
          <Dialog
            animation="none"
            class="w-80 gap-2 rounded-lg border border-border bg-popover p-4 shadow-lg"
            backdropClass="bg-background/40"
            accessibilityLabel="タブの名前を変更"
            onOpenChange={(e) => {
              if (!e.open) closeRename(false);
            }}
          >
            <Text class="text-sm text-popover-foreground">タブの名前を変更</Text>
            <Text class="text-xs text-muted-foreground">
              空のまま確定すると既定の名前へ戻ります。
            </Text>
            <Input
              testID="rename-tab-input"
              class="h-8 rounded-md border border-input px-2 text-sm text-foreground"
              defaultValue={target().name}
              autoFocus
              selectTextOnFocus
              onChange={(e) => renaming.set({ tabId: target().tabId, name: e.value })}
              onSubmit={() => closeRename(true)}
            />
          </Dialog>
        )}
      </If>
    </View>
  );
}
