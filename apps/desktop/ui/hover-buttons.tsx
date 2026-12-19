// タブの端に出すホバーボタン（設定のhoverButtons）。取っ手があれば押して開き、無ければ端の帯へ
// マウスを寄せた間だけ開く。同じ位置のボタンは1つの取っ手（または帯）と1枚の枠にまとめる。項目は開くたびに設定の関数で組み立て、押されたら設定の関数を呼ぶ。
// 項目のcontentはUI部品で描く。nshではHTMLを差し込めないので、htmlの項目はよく使うタグだけUI部品へ写して出し、設定のcssは使わない。
// floatingの取っ手のiconはlucideのアイコン名として描き、edgeの取っ手はshapeの形をCanvasに塗る。

import type {
  HoverButtonHandleShape,
  HoverButtonPosition,
  ResolvedHoverButtonConfig,
} from "@niwaterm/config";
import { DEFAULT_HOVER_HANDLE_ICON } from "../../../packages/config/src/hover-button";
import { Canvas, computed, effect, Path2D, signal, Text, token, untracked, View } from "nsh";
import { Popover } from "nsh/base";
import type { JSX } from "nsh/jsx-runtime";
import type { HoverButtonEntry } from "../../../packages/core/hover-buttons";
import { hoverButtonContextOf } from "../../../packages/core/tab-context";
import type { AppConfig } from "../config/app-config";
import type { AppState } from "../layout/app-state";
import { Icon, lucideIcon, Plus, themeRevision } from "./icons";
import { UiContentView } from "./ui-node";
import { contentOrHtml, uiContentText } from "./ui-node-model";
import { htmlToUiContent } from "../../../packages/core/html-to-ui";
import { groupHoverButtons, type HoverButtonGroup } from "./hover-button-groups";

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
 * 既定値（DEFAULT_HOVER_HANDLE_ICON）は文字なので、同じ形のアイコンに置き換える
 */
function FloatingHandleIcon(props: { icon: string }) {
  const named = props.icon === DEFAULT_HOVER_HANDLE_ICON ? MENU : lucideIcon(props.icon);
  return named ? (
    <Icon icon={named} color="muted-foreground" size={12} />
  ) : (
    <Text class="text-xs text-muted-foreground">{uiContentText(htmlToUiContent(props.icon))}</Text>
  );
}

/** "edge"の取っ手の大きさの基準(px)。形ごとの縦横はここから導く */
const EDGE_HANDLE_PX = 12;

const isCorner = (p: HoverButtonPosition) => p.includes("-");

/** "edge"の取っ手の縦横。辺なら長さが幅の2倍（長方形は細く長く）、角なら正方形 */
export function edgeHandleSize(
  position: HoverButtonPosition,
  shape: HoverButtonHandleShape,
): { width: number; height: number } {
  const s = EDGE_HANDLE_PX;
  if (isCorner(position)) {
    const side = shape === "rect" ? s : s * 1.5;
    return { width: side, height: side };
  }
  const [thick, long] = shape === "rect" ? [s / 2, s * 3] : [s, s * 2];
  return position === "left" || position === "right"
    ? { width: thick, height: long }
    : { width: long, height: thick };
}

/**
 * "edge"の取っ手の輪郭（SVGのパス）。辺なら端を軸に半分、角なら1/4に切った形で、
 * 丸は内側へ膨らむ半円・1/4円、ひし形は三角・直角三角形。長方形はnull（全面を塗る）
 */
export function edgeHandlePath(
  position: HoverButtonPosition,
  shape: HoverButtonHandleShape,
  w: number,
  h: number,
): string | null {
  if (shape === "rect") return null;
  const round: Record<HoverButtonPosition, string> = {
    left: `M0 0A${w} ${h / 2} 0 0 1 0 ${h}Z`,
    right: `M${w} 0A${w} ${h / 2} 0 0 0 ${w} ${h}Z`,
    top: `M0 0A${w / 2} ${h} 0 0 0 ${w} 0Z`,
    bottom: `M0 ${h}A${w / 2} ${h} 0 0 1 ${w} ${h}Z`,
    "top-left": `M0 0L${w} 0A${w} ${h} 0 0 1 0 ${h}Z`,
    "top-right": `M${w} 0L${w} ${h}A${w} ${h} 0 0 1 0 0Z`,
    "bottom-left": `M0 ${h}L0 0A${w} ${h} 0 0 1 ${w} ${h}Z`,
    "bottom-right": `M${w} ${h}L0 ${h}A${w} ${h} 0 0 1 ${w} 0Z`,
  };
  const diamond: Record<HoverButtonPosition, string> = {
    left: `M0 0L${w} ${h / 2}L0 ${h}Z`,
    right: `M${w} 0L0 ${h / 2}L${w} ${h}Z`,
    top: `M0 0L${w} 0L${w / 2} ${h}Z`,
    bottom: `M0 ${h}L${w / 2} 0L${w} ${h}Z`,
    "top-left": `M0 0L${w} 0L0 ${h}Z`,
    "top-right": `M0 0L${w} 0L${w} ${h}Z`,
    "bottom-left": `M0 0L${w} ${h}L0 ${h}Z`,
    "bottom-right": `M${w} 0L${w} ${h}L0 ${h}Z`,
  };
  return (shape === "round" ? round : diamond)[position];
}

/** 端に貼り付ける取っ手。地はprimaryを薄く塗り、載せている間と開いている間だけ濃くする */
function EdgeHandle(props: {
  position: HoverButtonPosition;
  shape: HoverButtonHandleShape;
  open: boolean;
}) {
  const size = edgeHandleSize(props.position, props.shape);
  return (
    <View class={props.open ? "opacity-100" : "opacity-60 hover:opacity-100"}>
      <Canvas
        style={size}
        draw={(cx, area) => {
          themeRevision();
          cx.resetTransform();
          cx.clearRect(0, 0, area.width, area.height);
          cx.globalAlpha = 0.7;
          cx.fillStyle = token("primary");
          const d = edgeHandlePath(props.position, props.shape, area.width, area.height);
          if (d === null) cx.fillRect(0, 0, area.width, area.height);
          else cx.fill(new Path2D(d));
        }}
      />
    </View>
  );
}

const PANEL_CLASS = "min-w-32 max-w-80 rounded-md border border-border bg-popover p-1 shadow-md";
const ITEM_CLASS = "cursor-pointer rounded-sm px-2 py-1 hover:bg-accent";

/** 項目に出すUI部品。htmlはlabelより優先する（labelは読み上げ・絞り込み用の文字） */
function entryContent(entry: HoverButtonEntry): HoverButtonEntry["content"] | null {
  const content = contentOrHtml(entry.content, "", entry.html);
  return content.length > 0 ? content : null;
}

/** 枠に並べる項目1件。同じ位置のボタンをまとめて並べるので、どのボタンの項目かも持つ */
interface GroupEntry {
  buttonId: string;
  entry: HoverButtonEntry;
}

function Items(props: { entries: GroupEntry[] | null; onRun: (item: GroupEntry) => void }) {
  return (
    <View class="gap-0.5">
      <If when={props.entries === null}>
        {() => <Text class="px-2 py-1 text-xs text-muted-foreground">読み込み中…</Text>}
      </If>
      <If when={props.entries?.length === 0}>
        {() => <Text class="px-2 py-1 text-xs text-muted-foreground">項目がありません</Text>}
      </If>
      <Each of={props.entries ?? []} key={(e) => `${e.buttonId}:${e.entry.id}`}>
        {(item) => (
          <View
            class={ITEM_CLASS}
            accessibilityLabel={item().entry.tooltip || item().entry.label}
            onPress={() => props.onRun(item())}
          >
            <If
              when={entryContent(item().entry)}
              else={<Text class="text-xs text-popover-foreground">{item().entry.label}</Text>}
            >
              {(content) => (
                <View class="flex-row items-center gap-1 text-xs text-popover-foreground">
                  <UiContentView content={content} size="xs" />
                </View>
              )}
            </If>
            <If when={item().entry.tooltip !== "" && item().entry.tooltip !== item().entry.label}>
              {() => (
                // 長いプロンプトで1項目が縦に伸び、目次に並ぶ項目数が減らないよう3行で切る
                <Text class="line-clamp-3 text-xs text-muted-foreground">
                  {item().entry.tooltip}
                </Text>
              )}
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}

/** 同じ位置・同じ開き方のボタンをまとめた1つの取っ手（または帯）と、それで開く1枚の枠 */
function HoverButtonGroupView(props: {
  app: AppState;
  config: AppConfig;
  tabId: string;
  group: HoverButtonGroup;
  onClose: () => void;
}) {
  const { group } = props;
  const owner = group.buttons[0]!;
  const opened = signal(false);
  const entries = signal<GroupEntry[] | null>(null);
  const revealed = () => {
    const r = revealedHover();
    return (
      group.revealButtons !== null && r?.tabId === props.tabId && r.position === group.position
    );
  };
  const open = () => opened() || revealed();
  // 閉じて開き直されたとき、前に組み立てた結果で上書きしないための世代
  const generation = signal(0);
  const load = (buttons: ResolvedHoverButtonConfig[]) => {
    const current = generation() + 1;
    generation.set(current);
    entries.set(null);
    const ctx = hoverButtonContextOf(props.app.manager, props.tabId);
    const handle = props.config.resolved().hoverButtonsHandle;
    // 1つのボタンの組み立てが失敗しても、他のボタンの項目は出す
    const lists = buttons.map((button) =>
      handle.build(ctx, button.id).then(
        (list) => list.map((entry) => ({ buttonId: button.id, entry })),
        (err: unknown) => {
          console.error(`[hoverButtons] ${String(err)}`);
          return [];
        },
      ),
    );
    void Promise.all(lists).then((results) => {
      if (current === generation()) entries.set(results.flat());
    });
  };
  const setOpen = (next: boolean) => {
    if (next && !open()) load(group.buttons);
    opened.set(next);
    if (!next) {
      if (revealed()) revealedHover.set(null);
      props.onClose();
    }
  };
  // CLIで出したときはsetOpenを通らないので、出た時点で組み立てる
  effect(() => {
    if (revealed()) untracked(() => load(group.revealButtons ?? group.buttons));
  });
  const run = (item: GroupEntry) => {
    setOpen(false);
    void props.config.resolved().hoverButtonsHandle.run(props.tabId, item.buttonId, item.entry.id);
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
  const placement = placementOf(group.position);
  return (
    <View
      class={(group.handle ? EDGE_CLASS : STRIP_EDGE_CLASS)[group.position]}
      style={{ pointerEvents: "box-none" }}
    >
      {group.handle ? (
        <Popover
          testID={`hover-button-${owner.id}`}
          open={open()}
          placement={placement}
          align={alignOf(group.position)}
          popupClass={PANEL_CLASS}
          onOpenChange={(e) => setOpen(e.open)}
          trigger={
            <View
              class={
                group.handle.style === "floating"
                  ? "m-1 rounded-full border border-border bg-popover p-1 shadow-sm"
                  : "cursor-pointer"
              }
              accessibilityLabel={`ホバーボタン ${owner.id}`}
            >
              {group.handle.style === "floating" ? (
                <FloatingHandleIcon icon={group.handle.icon} />
              ) : (
                <EdgeHandle position={group.position} shape={group.handle.shape} open={open()} />
              )}
            </View>
          }
        >
          {content()}
        </Popover>
      ) : (
        <Popover
          testID={`hover-button-${owner.id}`}
          class={group.position === "left" || group.position === "right" ? "flex-1" : undefined}
          open={open()}
          placement={placement}
          align={alignOf(group.position)}
          popupClass={PANEL_CLASS}
          onOpenChange={(e) => setOpen(e.open)}
          trigger={
            <Strip
              position={group.position}
              trigger={group.trigger}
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

/**
 * タブ`tabId`の端に、そのタブで出すホバーボタンを並べる。端末の上に重ねる。
 * 同じ位置のボタンは1つの取っ手（または帯）と1枚の枠へまとめ、設定に書いた順につなげて開く
 */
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
  // まとめるボタンが変わったら作り直す（代表の取っ手・並べる項目が変わるため）
  const ids = (list: ResolvedHoverButtonConfig[] | null) => list?.map((b) => b.id).join(",");
  const groupKey = (g: HoverButtonGroup) =>
    `${props.tabId()}:${g.key}:${ids(g.buttons)}:${ids(g.revealButtons) ?? "-"}`;
  return (
    <Each of={groupHoverButtons(buttons())} key={groupKey}>
      {(group) => (
        <HoverButtonGroupView
          app={props.app}
          config={props.config}
          tabId={props.tabId()}
          group={group()}
          onClose={props.onClose}
        />
      )}
    </Each>
  );
}
