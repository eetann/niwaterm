// ワークスペースのポップアップ（ADR 0005）。タイルの上に重ねて、中央（または指定の位置）に
// 指定の割合の大きさで出す。隠している間は描かないが、中のシェルは動き続ける。

import type { PopupToolbarMode } from "@niwaterm/config";
import { computed, signal, Text, View } from "nsh";
import { TerminalPane } from "niwaterm-native";
import { CopyModeBadge, inCopyMode } from "../ui/copy-mode-badge";
import { hintActive } from "../ui/hint-mode";
import type { PopupRenderState } from "../../../src/core/popup";
import { Hint, ICON_BUTTON_CLASS } from "../ui/hint";
import { ArrowUpToLine, Icon, Minus, X } from "../ui/icons";
import type { AppState } from "./app-state";

/** 大きさ・位置を指定していないときの、ウィンドウに対する割合 */
const DEFAULT_SIZE_PERCENT = 80;

export interface PopupViewProps {
  app: AppState;
  fontSize: () => number | null;
  lineHeight: () => number | null;
  /** CSSのfont-familyの並び。省略時はOSの等幅フォント */
  fontFamily?: () => string | null;
  holdInput: () => boolean;
  onHeldKey: () => void;
  /** 端末へ入力を戻している最中（BoardViewのrefocusing） */
  refocusing: () => boolean;
  /** フォーカス中のタイルの端末へ入力を戻す。ポップアップを隠したときに呼ぶ */
  onRefocus?: () => void;
  /** ツールバーの出し方（appearance.popupToolbar）。省略時は常に出す */
  toolbarMode?: () => PopupToolbarMode;
}

/** hoverのツールバーを呼び出す、枠の上端からの帯の高さ(px)。太いと端末の1行目の操作を吸う */
const TOOLBAR_REVEAL_EDGE = 4;

function boxStyle(popup: PopupRenderState) {
  const width = popup.width ?? DEFAULT_SIZE_PERCENT;
  const height = popup.height ?? DEFAULT_SIZE_PERCENT;
  return {
    width: `${width}%`,
    height: `${height}%`,
    left: `${popup.x ?? (100 - width) / 2}%`,
    top: `${popup.y ?? (100 - height) / 2}%`,
  } as const;
}

function PopupToolbar(props: PopupViewProps & { tabId: string }) {
  const { app } = props;
  const hide = (action: () => void) => {
    action();
    props.onRefocus?.();
  };
  return (
    <View class="h-6 flex-row items-center justify-between bg-muted px-2">
      <Text class="text-xs text-muted-foreground">
        {app.view().tabNames[props.tabId] ?? props.tabId}
      </Text>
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
  const hoverMode = () => props.toolbarMode?.() === "hover";
  // 呼び出しの帯とツールバーのどちらかにマウスがあれば出す
  const edgeHovered = signal(false);
  const barHovered = signal(false);
  const revealed = () => edgeHovered() || barHovered();
  return (
    <View class="absolute inset-0 bg-background/60">
      <View
        class="absolute overflow-hidden rounded-lg border border-border bg-background shadow-lg"
        style={boxStyle(popup)}
      >
        <If when={!hoverMode()}>{() => <PopupToolbar {...props} tabId={tabId} />}</If>
        <Each of={[sessionKey()]}>
          {(id) => (
            <TerminalPane
              session={id() === 0 ? null : id()}
              fontSize={props.fontSize()}
              lineHeight={props.lineHeight()}
              fontFamily={props.fontFamily?.() ?? null}
              focus={!props.refocusing()}
              holdInput={props.holdInput() || inCopyMode(id()) || hintActive()}
              onHeldKey={() => props.onHeldKey()}
              onResize={(e) =>
                app.manager.handleResize(tabId, e.cols, e.rows, e.cellWidth, e.cellHeight)
              }
            />
          )}
        </Each>
        <Each of={[sessionKey()]}>{(id) => <CopyModeBadge sessionId={id} />}</Each>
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
              <PopupToolbar {...props} tabId={tabId} />
            </View>
          )}
        </If>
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
