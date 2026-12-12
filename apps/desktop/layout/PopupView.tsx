// ワークスペースのポップアップ（ADR 0005）。タイルの上に重ねて、中央（または指定の位置）に
// 指定の割合の大きさで出す。隠している間は描かないが、中のシェルは動き続ける。

import { computed, Text, View } from "nsh";
import { TerminalPane } from "niwaterm-native";
import type { PopupRenderState } from "../../../src/core/popup";
import { Icon, X } from "../ui/icons";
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
}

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

function PopupBox(props: PopupViewProps & { popup: PopupRenderState }) {
  const { app, popup } = props;
  const tabId = popup.tabId;
  // セッションが起動したら（番号が変わったら）端末の部品を作り直す
  const sessionKey = computed(() => app.view().sessionIds[tabId] ?? 0);
  return (
    <View class="absolute inset-0 bg-background/60">
      <View
        class="absolute overflow-hidden rounded-lg border border-border bg-background shadow-lg"
        style={boxStyle(popup)}
      >
        <View class="h-6 flex-row items-center justify-between bg-muted px-2">
          <Text class="text-xs text-muted-foreground">{app.view().tabNames[tabId] ?? tabId}</Text>
          <View
            class="size-5 items-center justify-center rounded-sm hover:bg-accent"
            accessibilityLabel="ポップアップを閉じる"
            onPress={() => app.manager.closePopup()}
          >
            <Icon icon={X} color="muted-foreground" size={12} />
          </View>
        </View>
        <Each of={[sessionKey()]}>
          {(id) => (
            <TerminalPane
              session={id() === 0 ? null : id()}
              fontSize={props.fontSize()}
              lineHeight={props.lineHeight()}
              fontFamily={props.fontFamily?.() ?? null}
              focus={!props.refocusing()}
              holdInput={props.holdInput()}
              onHeldKey={() => props.onHeldKey()}
              onResize={(e) =>
                app.manager.handleResize(tabId, e.cols, e.rows, e.cellWidth, e.cellHeight)
              }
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
