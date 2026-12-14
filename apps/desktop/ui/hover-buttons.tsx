// タブの端に出すホバーボタン（設定のhoverButtons）。取っ手があれば押して開き、無ければ端の帯へ
// マウスを寄せた間だけ開く。項目は開くたびに設定の関数で組み立て、押されたら設定の関数を呼ぶ。
// 項目のcontentはUI部品で描く。nshではHTMLを差し込めないので、htmlの項目はタグを除いた文字で出し、設定のcssは使わない。
// floatingの取っ手のiconはlucideのアイコン名として描く。

import type { HoverButtonPosition, ResolvedHoverButtonConfig } from "@niwaterm/config";
import { DEFAULT_HOVER_HANDLE_ICON } from "../../../packages/config/src/hover-button";
import { computed, effect, signal, Text, untracked, View } from "nsh";
import { Popover } from "nsh/base";
import type { JSX } from "nsh/jsx-runtime";
import type { HoverButtonEntry } from "../../../src/core/hover-buttons";
import { hoverButtonContextOf } from "../../../src/core/tab-context";
import type { AppConfig } from "../config/app-config";
import type { AppState } from "../layout/app-state";
import { Icon, lucideIcon, Plus } from "./icons";
import { stripTags } from "./status-bar";
import { UiContentView } from "./ui-node";

/** `niwa tab hover reveal`で出したままにしている枠。nullなら無し */
export const revealedHover = signal<{ tabId: string; position: HoverButtonPosition } | null>(null);

type Placement = "top" | "bottom" | "left" | "right";

/** 取っ手・帯を置く場所のクラス。端に貼り付ける */
const EDGE_CLASS: Record<HoverButtonPosition, string> = {
  "top-left": "absolute top-0 left-0",
  top: "absolute top-0 inset-x-0 items-center",
  "top-right": "absolute top-0 right-0",
  left: "absolute left-0 inset-y-0 justify-center",
  right: "absolute right-0 inset-y-0 justify-center",
  "bottom-left": "absolute bottom-0 left-0",
  bottom: "absolute bottom-0 inset-x-0 items-center",
  "bottom-right": "absolute bottom-0 right-0",
};

/** 取っ手の無い帯は辺いっぱいに伸ばす（取っ手は辺の中央に置く） */
const STRIP_EDGE_CLASS: Record<HoverButtonPosition, string> = {
  ...EDGE_CLASS,
  top: "absolute top-0 inset-x-0",
  left: "absolute left-0 inset-y-0",
  right: "absolute right-0 inset-y-0",
  bottom: "absolute bottom-0 inset-x-0",
};

/** 枠を開く向き。タイルの内側へ開く */
function placementOf(position: HoverButtonPosition): Placement {
  if (position.startsWith("top")) return "bottom";
  if (position.startsWith("bottom")) return "top";
  return position === "left" ? "right" : "left";
}

/** 枠を取っ手のどちら側へ揃えるか。右寄りの位置で始端に揃えると、枠がタイルの右へはみ出す */
function alignOf(position: HoverButtonPosition): "start" | "center" | "end" {
  if (position.endsWith("-right")) return "end";
  if (position.endsWith("-left")) return "start";
  return "center";
}

/**
 * 取っ手が無いときの見えない帯。辺なら辺に沿って伸ばし、角なら正方形にする。
 * 地も中身も無いViewはマウスの当たり判定に載らないので、自分でonMouseEnterを受ける
 */
function Strip(props: {
  position: HoverButtonPosition;
  trigger: number;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const t = props.trigger;
  const p = props.position;
  const size =
    p === "top" || p === "bottom"
      ? { cls: "self-stretch", style: { height: t } }
      : p === "left" || p === "right"
        ? { cls: "flex-1", style: { width: t } }
        : { cls: "", style: { width: t * 2, height: t * 2 } };
  return (
    <View
      class={size.cls}
      style={size.style}
      onMouseEnter={props.onEnter}
      onMouseLeave={props.onLeave}
    />
  );
}

/** 帯からも枠からも外れてから閉じるまで(ms)。帯から枠へマウスを移す間に閉じないため */
const STRIP_CLOSE_DELAY_MS = 300;

const ELLIPSIS = lucideIcon("ellipsis") ?? Plus;
const MENU = lucideIcon("menu") ?? ELLIPSIS;

/**
 * "floating"の取っ手の中身。handle.iconはlucideのアイコン名で、名前でなければ文字として出す。
 * 既定値（DEFAULT_HOVER_HANDLE_ICON）はElectrobun版のHTML向けの文字なので、同じ形のアイコンに置き換える
 */
function FloatingHandleIcon(props: { icon: string }) {
  const named = props.icon === DEFAULT_HOVER_HANDLE_ICON ? MENU : lucideIcon(props.icon);
  return named ? (
    <Icon icon={named} color="muted-foreground" size={12} />
  ) : (
    <Text class="text-xs text-muted-foreground">{stripTags(props.icon)}</Text>
  );
}
const PANEL_CLASS = "min-w-32 max-w-80 rounded-md border border-border bg-popover p-1 shadow-md";
const ITEM_CLASS = "cursor-pointer rounded-sm px-2 py-1 hover:bg-accent";

function Items(props: {
  entries: HoverButtonEntry[] | null;
  onRun: (entry: HoverButtonEntry) => void;
}) {
  return (
    <View class="gap-0.5">
      <If when={props.entries === null}>
        {() => <Text class="px-2 py-1 text-xs text-muted-foreground">読み込み中…</Text>}
      </If>
      <If when={props.entries?.length === 0}>
        {() => <Text class="px-2 py-1 text-xs text-muted-foreground">項目がありません</Text>}
      </If>
      <Each of={props.entries ?? []} key={(e) => e.id}>
        {(entry) => (
          <View
            class={ITEM_CLASS}
            accessibilityLabel={entry().tooltip || entry().label}
            onPress={() => props.onRun(entry())}
          >
            <If
              when={entry().content.length > 0 ? entry().content : null}
              else={
                <Text class="text-xs text-popover-foreground">
                  {entry().html !== "" ? stripTags(entry().html) : entry().label}
                </Text>
              }
            >
              {(content) => (
                <View class="flex-row items-center gap-1 text-xs text-popover-foreground">
                  <UiContentView content={content} size="xs" />
                </View>
              )}
            </If>
            <If when={entry().tooltip !== "" && entry().tooltip !== entry().label}>
              {() => <Text class="text-xs text-muted-foreground">{entry().tooltip}</Text>}
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}

function HoverButton(props: {
  app: AppState;
  config: AppConfig;
  tabId: string;
  button: ResolvedHoverButtonConfig;
  onClose: () => void;
}) {
  const { button } = props;
  const opened = signal(false);
  const entries = signal<HoverButtonEntry[] | null>(null);
  const revealed = () => {
    const r = revealedHover();
    return r?.tabId === props.tabId && r.position === button.position;
  };
  const open = () => opened() || revealed();
  // 閉じて開き直されたとき、前に組み立てた結果で上書きしないための世代
  const generation = signal(0);
  const load = () => {
    const current = generation() + 1;
    generation.set(current);
    entries.set(null);
    const ctx = hoverButtonContextOf(props.app.manager, props.tabId);
    props.config
      .resolved()
      .hoverButtonsHandle.build(ctx, button.id)
      .then(
        (list) => {
          if (current === generation()) entries.set(list);
        },
        (err: unknown) => {
          console.error(`[hoverButtons] ${String(err)}`);
          entries.set([]);
        },
      );
  };
  const setOpen = (next: boolean) => {
    if (next && !open()) load();
    opened.set(next);
    if (!next) {
      if (revealed()) revealedHover.set(null);
      props.onClose();
    }
  };
  // CLIで出したときはsetOpenを通らないので、出た時点で組み立てる
  effect(() => {
    if (revealed()) untracked(load);
  });
  const run = (entry: HoverButtonEntry) => {
    setOpen(false);
    void props.config.resolved().hoverButtonsHandle.run(props.tabId, button.id, entry.id);
  };
  // 取っ手の無い帯は、帯と枠のどちらにもマウスが無くなったら閉じる
  const stripHovered = signal(false);
  const panelHovered = signal(false);
  const closeSoon = () => {
    setTimeout(() => {
      if (!untracked(stripHovered) && !untracked(panelHovered) && untracked(opened)) {
        setOpen(false);
      }
    }, STRIP_CLOSE_DELAY_MS);
  };
  const content = (): JSX.Element => <Items entries={entries()} onRun={run} />;
  const placement = placementOf(button.position);
  return (
    <View
      class={(button.handle ? EDGE_CLASS : STRIP_EDGE_CLASS)[button.position]}
      style={{ pointerEvents: "box-none" }}
    >
      {button.handle ? (
        <Popover
          testID={`hover-button-${button.id}`}
          open={open()}
          placement={placement}
          align={alignOf(button.position)}
          popupClass={PANEL_CLASS}
          onOpenChange={(e) => setOpen(e.open)}
          trigger={
            <View
              class={
                button.handle.style === "floating"
                  ? "m-1 rounded-full border border-border bg-popover p-1 shadow-sm"
                  : "rounded-sm bg-muted/80 p-0.5 hover:bg-accent"
              }
              accessibilityLabel={`ホバーボタン ${button.id}`}
            >
              {button.handle.style === "floating" ? (
                <FloatingHandleIcon icon={button.handle.icon} />
              ) : (
                <Icon icon={ELLIPSIS} color="muted-foreground" size={12} />
              )}
            </View>
          }
        >
          {content()}
        </Popover>
      ) : (
        <Popover
          testID={`hover-button-${button.id}`}
          class={button.position === "left" || button.position === "right" ? "flex-1" : undefined}
          open={open()}
          placement={placement}
          align={alignOf(button.position)}
          popupClass={PANEL_CLASS}
          onOpenChange={(e) => setOpen(e.open)}
          trigger={
            <Strip
              position={button.position}
              trigger={button.trigger}
              onEnter={() => {
                stripHovered.set(true);
                if (!open()) setOpen(true);
              }}
              onLeave={() => {
                stripHovered.set(false);
                // 枠を出すと枠の層がホバーを取るので、開いた直後に帯から出た扱いになる。
                // 開いている間は帯から出ても閉じず、枠から出たとき・外を押したとき・Escで閉じる
                if (!untracked(open)) closeSoon();
              }}
            />
          }
        >
          <View
            onMouseEnter={() => {
              panelHovered.set(true);
            }}
            onMouseLeave={() => {
              panelHovered.set(false);
              closeSoon();
            }}
          >
            {content()}
          </View>
        </Popover>
      )}
    </View>
  );
}

/** タブ`tabId`の端に、そのタブで出すホバーボタンを並べる。端末の上に重ねる */
export function HoverButtons(props: {
  app: AppState;
  config: AppConfig;
  tabId: () => string;
  /** 枠を閉じたら端末へ入力を戻す */
  onClose: () => void;
}) {
  // タブ変数・cwdが変わるたびに、どのボタンを出すかを決め直す
  const buttons = computed(
    () => {
      props.app.view();
      const tabId = props.tabId();
      const resolved = props.config.resolved();
      const ctx = hoverButtonContextOf(props.app.manager, tabId);
      const ids = new Set(resolved.hoverButtonsHandle.activeIdsByTab([ctx])[tabId] ?? []);
      return resolved.hoverButtons.filter((b) => ids.has(b.id));
    },
    { equals: (a, b) => a.length === b.length && a.every((x, i) => x === b[i]) },
  );
  return (
    <Each of={buttons()} key={(b) => `${props.tabId()}:${b.id}`}>
      {(button) => (
        <HoverButton
          app={props.app}
          config={props.config}
          tabId={props.tabId()}
          button={button()}
          onClose={props.onClose}
        />
      )}
    </Each>
  );
}
