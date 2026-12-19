// 画面の右下に出す短い知らせ（設定のniwa.ui.toast）。OSの通知と違ってniwatermの中だけに出し、
// 出したときにフォーカスしていたウィンドウへ載せる。フォーカスは奪わない（端末へ打ち続けられる）。
// 寿命と重なりはnsh-baseのToastManager・ToastStackに任せ、見た目だけをここで決める。

import type { NiwaUiToastTone } from "@niwaterm/config";
import { cleanup, Overlay, signal, Text, View } from "nsh";
import { Toast, type ToastEntry, ToastManager, ToastStack } from "nsh/base";
import type { JSX } from "nsh/jsx-runtime";
import type { NiwaUiToastRequest } from "../../../packages/core/niwa-ui";
import { type ColorToken, Icon, lucideIcon, X } from "./icons";

/** 同時に見せる数 */
const LIMIT = 3;
/** 寿命を進める間隔(ms)。出ている間だけ回す */
const TICK_MS = 50;

const TONE_ICON: Record<NiwaUiToastTone, { icon: string; color: ColorToken } | null> = {
  default: null,
  info: { icon: "info", color: "info" },
  success: { icon: "circle-check", color: "success" },
  warning: { icon: "triangle-alert", color: "warning" },
  destructive: { icon: "circle-x", color: "destructive" },
};

interface ToastValue {
  windowId: string;
  request: NiwaUiToastRequest;
}

export interface Toaster {
  /** ウィンドウ`windowId`にトーストを出す */
  show(windowId: string, request: NiwaUiToastRequest): void;
  /** ウィンドウ`windowId`のトーストを描く部品。ウィンドウの中身の最後に置く */
  View: (props: { windowId: string }) => JSX.Element;
}

export function createToaster(): Toaster {
  const manager = new ToastManager();
  cleanup(() => manager.dispose());
  const shown = signal<ToastEntry[]>([]);
  const expanded = signal(false);
  let ticking: ReturnType<typeof setInterval> | undefined;
  let seq = 0;

  const sync = () => shown.set(manager.visible(LIMIT));
  const tick = () => {
    if (manager.advance(expanded()).changed) sync();
    if (manager.isEmpty() && ticking !== undefined) {
      clearInterval(ticking);
      ticking = undefined;
    }
  };
  const run = () => {
    sync();
    ticking ??= setInterval(tick, TICK_MS);
  };
  cleanup(() => {
    if (ticking !== undefined) clearInterval(ticking);
  });
  const dismiss = (id: string) => {
    manager.dismiss(id);
    run();
  };

  function Item(props: { entry: ToastEntry; value: ToastValue }) {
    const r = props.value.request;
    const tone = TONE_ICON[r.tone];
    return (
      <Toast
        transitionStatus={props.entry.status}
        accessibilityLabel={[r.title, r.body].filter(Boolean).join(". ")}
        onDismissRequest={() => dismiss(props.entry.id)}
        class="flex-row items-start gap-2 rounded-lg border border-border bg-popover p-3 shadow-lg transition-all duration-200 ease-out"
        startingClass="opacity-0 translate-y-4"
        endingClass="opacity-0 scale-95"
        swipingClass="transition-none"
        swipeDirection="right"
      >
        {tone ? <Icon icon={lucideIcon(tone.icon) ?? X} color={tone.color} size={16} /> : null}
        <View class="flex-1 gap-0.5">
          <Text class="text-sm font-semibold text-popover-foreground">{r.title}</Text>
          <If when={r.body !== ""}>
            {() => <Text class="text-xs text-muted-foreground">{r.body}</Text>}
          </If>
        </View>
        <View
          class="cursor-pointer rounded-sm p-0.5 hover:bg-accent"
          accessibilityLabel="閉じる"
          onPress={() => dismiss(props.entry.id)}
        >
          <Icon icon={X} color="muted-foreground" size={12} />
        </View>
      </Toast>
    );
  }

  return {
    show(windowId, request) {
      seq++;
      const value: ToastValue = { windowId, request };
      manager.push(`toast-${seq}`, value, {
        timeout: Number.isFinite(request.duration) ? request.duration : null,
      });
      run();
    },
    View(props) {
      const mine = () =>
        shown().filter(
          (e) => (manager.get(e.id) as ToastValue | null)?.windowId === props.windowId,
        );
      return (
        <If when={mine().length > 0}>
          {() => (
            <Overlay
              style={{
                pointerEvents: "box-none",
                left: 0,
                right: 0,
                bottom: 0,
                padding: 16,
                paddingBottom: 40,
                alignItems: "flex-end",
              }}
            >
              <ToastStack
                placement="bottomRight"
                style={{ width: 320, maxWidth: "100%" }}
                closeOnEscape={false}
                onExpandedChange={(e) => expanded.set(e.expanded)}
              >
                <Each of={mine()} key={(e: ToastEntry) => e.id}>
                  {(entry) => {
                    const value = manager.get(entry().id) as ToastValue | null;
                    return value ? <Item entry={entry()} value={value} /> : null;
                  }}
                </Each>
              </ToastStack>
            </Overlay>
          )}
        </If>
      );
    },
  };
}
