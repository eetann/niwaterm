// ワークスペースのポップアップ（ADR 0005）。タイルの上に重ねて、中央（または指定の位置）に
// 指定の割合の大きさで出す。隠している間は描かないが、中のシェルは動き続ける。

import type { PopupToolbarMode } from "@niwaterm/config";
import { AnimatedValue, computed, type PanEvent, signal, Text, View } from "nsh";
import { TerminalPane } from "niwaterm-native";
import { inCopyMode, inCopyModeSearch, TerminalBadges } from "../ui/copy-mode-badge";
import { copiedNotice } from "../terminal/clipboard";
import { hintActive } from "../ui/hint-mode";
import type { PopupRenderState } from "../../../src/core/popup";
import type { TabId } from "../../../src/core/tile-layout";
import {
  clampPopupGeometry,
  type PopupDragMode,
  resolvePopupDrag,
  toPercentGeometry,
} from "../../../src/core/popup-geometry";
import { Hint, ICON_BUTTON_CLASS } from "../ui/hint";
import { ArrowUpToLine, Icon, Minus, X } from "../ui/icons";
import type { AppConfig } from "../config/app-config";
import { paneLinksOf } from "../terminal/links";
import type { AppState } from "./app-state";

/** 大きさ・位置を指定していないときの、ウィンドウに対する割合 */
const DEFAULT_SIZE_PERCENT = 80;

export interface PopupViewProps {
  app: AppState;
  /** 設定。端末の出力の中のリンクの扱い（`link`・`niwa.on("open-link")`）に使う */
  config?: AppConfig;
  fontSize: () => number | null;
  lineHeight: () => number | null;
  /** CSSのfont-familyの並び。省略時はOSの等幅フォント */
  fontFamily?: () => string | null;
  holdInput: () => boolean;
  onHeldKey: (text: string | null) => void;
  /** 端末へ入力を戻している最中（BoardViewのrefocusing） */
  refocusing: () => boolean;
  /** フォーカス中のタイルの端末へ入力を戻す。ポップアップを隠したときに呼ぶ */
  onRefocus?: () => void;
  /** ツールバーの出し方（appearance.popupToolbar）。省略時は常に出す */
  toolbarMode?: () => PopupToolbarMode;
  /** このポップアップを描くOSウィンドウ（WindowManagerのid）。コピー完了バッジを出す先の判定に使う */
  windowId?: string;
  /** 端末`sessionId`（タブ`tabId`）でマウスの選択を終えた */
  onSelectionEnd?: (tabId: TabId, sessionId: number) => void;
}

/** hoverのツールバーを呼び出す、枠の上端からの帯の高さ(px)。太いと端末の1行目の操作を吸う */
const TOOLBAR_REVEAL_EDGE = 4;

/** ツールバーとボタン3つが潰れず、端末が数行残る大きさを下限にする */
const MIN_POPUP_SIZE = { width: 120, height: 80 };

/** 大きさを変える取っ手の太さ(pt)。枠の辺・角に重ねる */
const RESIZE_HANDLE = 6;

/** ウィンドウに対する割合で表した、今の枠の位置と大きさ */
function geometryOf(popup: PopupRenderState) {
  const width = popup.width ?? DEFAULT_SIZE_PERCENT;
  const height = popup.height ?? DEFAULT_SIZE_PERCENT;
  return {
    x: popup.x ?? (100 - width) / 2,
    y: popup.y ?? (100 - height) / 2,
    width,
    height,
  };
}

function boxStyle(popup: PopupRenderState) {
  const g = geometryOf(popup);
  return {
    width: `${g.width}%`,
    height: `${g.height}%`,
    left: `${g.x}%`,
    top: `${g.y}%`,
  } as const;
}

/** 辺・角の取っ手の置き場所とカーソル */
const RESIZE_HANDLES: readonly {
  mode: Exclude<PopupDragMode, "move">;
  class: string;
  cursor: "ns-resize" | "ew-resize" | "nwse-resize" | "nesw-resize";
}[] = [
  { mode: "n", class: "absolute inset-x-2 top-0", cursor: "ns-resize" },
  { mode: "s", class: "absolute inset-x-2 bottom-0", cursor: "ns-resize" },
  { mode: "w", class: "absolute inset-y-2 left-0", cursor: "ew-resize" },
  { mode: "e", class: "absolute inset-y-2 right-0", cursor: "ew-resize" },
  { mode: "nw", class: "absolute left-0 top-0", cursor: "nwse-resize" },
  { mode: "ne", class: "absolute right-0 top-0", cursor: "nesw-resize" },
  { mode: "sw", class: "absolute bottom-0 left-0", cursor: "nesw-resize" },
  { mode: "se", class: "absolute bottom-0 right-0", cursor: "nwse-resize" },
];

function handleSize(mode: PopupDragMode) {
  if (mode === "n" || mode === "s") return { height: RESIZE_HANDLE };
  if (mode === "w" || mode === "e") return { width: RESIZE_HANDLE };
  return { width: RESIZE_HANDLE * 2, height: RESIZE_HANDLE * 2 };
}

function PopupToolbar(
  props: PopupViewProps & {
    tabId: string;
    /** ツールバーを掴んで動かしている間、枠を追従させる値 */
    drag?: { x: AnimatedValue; y: AnimatedValue };
    onDrag?: (mode: PopupDragMode, e: PanEvent) => void;
  },
) {
  const { app } = props;
  const hide = (action: () => void) => {
    action();
    props.onRefocus?.();
  };
  return (
    <View class="h-6 flex-row items-center justify-between bg-muted px-2">
      <View
        testID="popup-move-handle"
        class="h-full flex-1 justify-center"
        style={{ cursor: "move" }}
        pan={props.drag ?? {}}
        onPanEnd={(e) => props.onDrag?.("move", e)}
      >
        <Text class="text-xs text-muted-foreground">
          {app.view().tabNames[props.tabId] ?? props.tabId}
        </Text>
      </View>
      <View class="flex-row items-center gap-0.5">
        <View
          class={ICON_BUTTON_CLASS}
          accessibilityLabel="タブへ昇格"
          tooltip={<Hint label="タブへ昇格" />}
          onPress={() => hide(() => app.manager.promotePopup())}
        >
          <Icon icon={ArrowUpToLine} color="muted-foreground" size={12} />
        </View>
        <View
          class={ICON_BUTTON_CLASS}
          accessibilityLabel="最小化"
          tooltip={<Hint label="最小化" />}
          onPress={() => hide(() => app.manager.togglePopupVisibility())}
        >
          <Icon icon={Minus} color="muted-foreground" size={12} />
        </View>
        <View
          class={ICON_BUTTON_CLASS}
          accessibilityLabel="ポップアップを閉じる"
          tooltip={<Hint label="閉じる" />}
          onPress={() => hide(() => app.manager.closePopup())}
        >
          <Icon icon={X} color="muted-foreground" size={12} />
        </View>
      </View>
    </View>
  );
}

function PopupBox(props: PopupViewProps & { popup: PopupRenderState }) {
  const { app, popup } = props;
  const tabId = popup.tabId;
  // セッションが起動したら（番号が変わったら）端末の部品を作り直す
  const sessionKey = computed(() => app.view().sessionIds[tabId] ?? 0);
  // 端末はキーをPTYへ直接書くので、コマンドが終わった後はキーを止めてアプリへ回し、閉じさせる
  const exited = () => app.view().popup?.exited === true;
  const scrolled = signal(false);
  const composing = signal("");
  const hoverMode = () => props.toolbarMode?.() === "hover";
  // 呼び出しの帯とツールバーのどちらかにマウスがあれば出す
  const edgeHovered = signal(false);
  const barHovered = signal(false);
  const revealed = () => edgeHovered() || barHovered();
  // 移動のドラッグ中は枠を指に追従させる。大きさはドラッグ中に変えられないので、離したときに決める
  const dragX = new AnimatedValue(0);
  const dragY = new AnimatedValue(0);
  const container = signal({ width: 0, height: 0 });
  const onDrag = (mode: PopupDragMode, e: PanEvent) => {
    dragX.set(0);
    dragY.set(0);
    const size = container();
    if (e.cancelled || size.width === 0 || size.height === 0) return;
    const g = geometryOf(popup);
    const start = {
      left: (g.x / 100) * size.width,
      top: (g.y / 100) * size.height,
      width: (g.width / 100) * size.width,
      height: (g.height / 100) * size.height,
    };
    const rect = resolvePopupDrag({
      mode,
      start,
      dx: e.translation.x,
      dy: e.translation.y,
      container: size,
      min: MIN_POPUP_SIZE,
    });
    app.manager.setPopupGeometry(clampPopupGeometry(toPercentGeometry(rect, size)));
    props.onRefocus?.();
  };
  return (
    <View
      class="absolute inset-0 bg-background/60"
      onLayout={(e) => container.set({ width: e.bounds.size.width, height: e.bounds.size.height })}
    >
      <View
        class="absolute overflow-hidden rounded-lg border border-border bg-background shadow-lg"
        style={{ ...boxStyle(popup), transform: [{ translateX: dragX }, { translateY: dragY }] }}
      >
        <If when={!hoverMode()}>
          {() => (
            <PopupToolbar {...props} tabId={tabId} drag={{ x: dragX, y: dragY }} onDrag={onDrag} />
          )}
        </If>
        <Each of={[sessionKey()]}>
          {(id) => {
            const links = paneLinksOf(app.manager, props.config, tabId);
            return (
              <TerminalPane
                session={id() === 0 ? null : id()}
                fontSize={props.fontSize()}
                lineHeight={props.lineHeight()}
                fontFamily={props.fontFamily?.() ?? null}
                focus={!props.refocusing()}
                holdInput={props.holdInput() || inCopyMode(id()) || hintActive() || exited()}
                composeOutside={inCopyModeSearch(id())}
                onCompositionChange={(e) => composing.set(e.text)}
                onHeldKey={(e) => {
                  // prefixの2打目待ち・コピーモード・ヒントのキーを先に通す
                  if (exited() && !props.holdInput() && !inCopyMode(id()) && !hintActive()) {
                    app.manager.handleInput(tabId, e.text ?? "");
                  } else props.onHeldKey(e.text);
                }}
                onResize={(e) =>
                  app.manager.handleResize(tabId, e.cols, e.rows, e.cellWidth, e.cellHeight)
                }
                onSelectionEnd={() => {
                  if (id() !== 0) props.onSelectionEnd?.(tabId, id());
                }}
                onScrollChange={(e) => scrolled.set(e.scrolled)}
                linkModifier={links.modifier()}
                linkHighlight={links.highlight()}
                onLinkHover={links.onLinkHover}
                onLinkLeave={links.onLinkLeave}
                onLinkClick={links.onLinkClick}
              />
            );
          }}
        </Each>
        <Each of={[sessionKey()]}>
          {(id) => (
            <TerminalBadges
              sessionId={id}
              scrolled={scrolled}
              composition={composing}
              showCopied={() => copiedNotice()?.windowId === (props.windowId ?? null)}
            />
          )}
        </Each>
        <If when={hoverMode()}>
          {() => (
            <View
              testID="popup-toolbar-reveal-edge"
              class="absolute inset-x-0 top-0"
              style={{ height: TOOLBAR_REVEAL_EDGE }}
              onMouseEnter={() => edgeHovered.set(true)}
              onMouseLeave={() => edgeHovered.set(false)}
            />
          )}
        </If>
        <If when={hoverMode()}>
          {() => (
            // 出し入れは不透明度だけで行い、端末のcols/rowsを振り直さない
            <View
              class="absolute inset-x-0 top-0 border-b border-border"
              style={{
                opacity: revealed() ? 1 : 0,
                pointerEvents: revealed() ? "auto" : "none",
                transitionProperty: "opacity",
                transitionDuration: 100,
              }}
              onMouseEnter={() => barHovered.set(true)}
              onMouseLeave={() => barHovered.set(false)}
            >
              <PopupToolbar
                {...props}
                tabId={tabId}
                drag={{ x: dragX, y: dragY }}
                onDrag={onDrag}
              />
            </View>
          )}
        </If>
        <Each of={RESIZE_HANDLES}>
          {(handle) => (
            <View
              testID={`popup-resize-${handle().mode}`}
              class={handle().class}
              style={{ ...handleSize(handle().mode), cursor: handle().cursor }}
              pan={{}}
              onPanEnd={(e) => onDrag(handle().mode, e)}
            />
          )}
        </Each>
      </View>
    </View>
  );
}

export function PopupView(props: PopupViewProps) {
  // 大きさ・位置・表示が変わったときだけ組み直す
  const popup = computed(
    () => {
      const p = props.app.view().popup;
      return p?.visible ? p : null;
    },
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  return (
    <Each of={[popup()]}>
      {(p) => <If when={p()}>{(current) => <PopupBox {...props} popup={current()} />}</If>}
    </Each>
  );
}
