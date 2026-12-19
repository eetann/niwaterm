// タブの端に出るホバーボタン（hoverButtons）の帯を張る判定と、項目の組み立て・実行。
// ユーザー設定の関数はbun側でしか呼べないため、webviewへはラベルとidだけを渡し、
// 押された項目のidからここでrunを引いて実行する（mouse.selectionMenuと同じ方式）。
//
// show（帯を張るか）とitems（並べる項目）で評価のタイミングを分けている。showは描画のたびに
// 全タブぶん問われるのでタブの状況が変わった時だけ呼び、itemsはホバーした瞬間に1回だけ呼ぶ。
// こうするとitems側は重い処理（ファイル読み直し等）を書けるうえ、帯はユーザーが本当に置いた
// タブにしか張られない（帯はターミナルのクリック・選択を奪うため、無条件には張れない）。

import type {
  HoverButtonContext,
  HoverButtonItem,
  HoverButtonItemsFn,
  HoverButtonPosition,
  Niwa,
  ResolvedHoverButtonConfig,
  ResolvedHoverButtonHandle,
  UiContent,
} from "@niwaterm/config";
import type { HoverButtonListEntry } from "./ipc-handler";
import { contentOf } from "./status-bar";
import { hoverButtonContextOf, type TabContextSource } from "./tab-context";
import type { TabId } from "./tile-layout";

/** 関数を含む解決済みの1エントリ。webviewへ渡せない部分をbun側に残すための型 */
export interface HoverButtonGroup {
  id: string;
  position: HoverButtonPosition;
  css: string;
  /** 取っ手。nullなら呼び出しの帯で開く */
  handle: ResolvedHoverButtonHandle | null;
  /** 呼び出しの帯の太さ(px) */
  trigger: number;
  /** 省略時（undefined）は全てのターミナルタブへ帯を張る */
  show: ((ctx: HoverButtonContext) => boolean) | undefined;
  items: HoverButtonItemsFn;
}

/** webviewへ渡す項目1件。runの実体はbun側に残す */
export interface HoverButtonEntry {
  id: string;
  /** 表示にはcontent・htmlが優先される。どちらも空ならこれを出す */
  label: string;
  /** 未指定は空文字列 */
  html: string;
  /** UI部品。未指定は空配列 */
  content: UiContent[];
  /** 未指定は空文字列（webview側はlabelで代替する） */
  tooltip: string;
}

export interface HoverButtonsHandle {
  /** webviewへ配る定義（関数を除いたもの）。設定に並べた順 */
  resolved(): ResolvedHoverButtonConfig[];
  /**
   * タブごとに帯を張るボタンidを決める。showの評価はタブの状況（cwd・タブ変数・タブ名）が
   * 前回と変わったタブだけで行う
   */
  activeIdsByTab(contexts: HoverButtonContext[]): Record<string, string[]>;
  /** ホバーされた時に呼ぶ。未知のid・showがfalseのタブなら空配列 */
  build(ctx: HoverButtonContext, buttonId: string): Promise<HoverButtonEntry[]>;
  /** webviewで押された項目を実行する。idが古い・存在しない場合は何もしない */
  run(tabId: string, buttonId: string, entryId: string): Promise<void>;
}

function isValidItem(value: unknown): value is HoverButtonItem {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  if (typeof item["run"] !== "function") return false;
  // label・html・contentのどれも無い項目は画面上で幅を持たず押せないため、どれか1つは必要
  return (
    typeof item["label"] === "string" ||
    typeof item["html"] === "string" ||
    contentOf(item["content"]).length > 0
  );
}

/**
 * runを保持しておく枠の数の上限。同時に開くのは1つの位置ぶん（数個）なので、
 * 直近の開き直しぶんが残れば足りる
 */
const MAX_RETAINED_BUTTONS = 32;

/** showの評価をやり直すかの判定に使う、タブの状況をまとめた文字列 */
function contextKey(ctx: HoverButtonContext): string {
  return JSON.stringify([ctx.tabName ?? null, ctx.vars]);
}

export function createHoverButtons(groups: HoverButtonGroup[], niwa: Niwa): HoverButtonsHandle {
  const resolvedList: ResolvedHoverButtonConfig[] = groups.map((group) => ({
    id: group.id,
    position: group.position,
    css: group.css,
    handle: group.handle,
    trigger: group.trigger,
  }));
  const groupById = new Map(groups.map((group) => [group.id, group]));
  /**
   * tabId → 前回showを評価した時の状況と、その結果。ウィンドウごとに描画が走るため
   * 「今回渡されなかったタブ」を閉じたタブとはみなせず、刈り取りはしない。
   * 1エントリは文字列1本とid配列だけで、タブidはセッション内で使い回されない
   */
  const showCache = new Map<string, { key: string; ids: string[] }>();
  /** `tabId buttonId` → その枠で今出している項目のrun。開き直すたびに丸ごと差し替える */
  const runsByButton = new Map<string, Map<string, HoverButtonItem["run"]>>();
  let generation = 0;

  function runKey(tabId: string, buttonId: string): string {
    return `${tabId}\0${buttonId}`;
  }

  function evaluateShow(ctx: HoverButtonContext): string[] {
    const ids: string[] = [];
    for (const group of groups) {
      if (group.show === undefined) {
        ids.push(group.id);
        continue;
      }
      let visible: unknown;
      try {
        visible = group.show(ctx);
      } catch (err) {
        console.log(`[bun] hoverButtons[${group.id}].show failed: ${String(err)}`);
        continue;
      }
      if (visible === true) ids.push(group.id);
    }
    return ids;
  }

  return {
    resolved() {
      return resolvedList;
    },
    activeIdsByTab(contexts) {
      const result: Record<string, string[]> = {};
      if (groups.length === 0) {
        showCache.clear();
        return result;
      }
      for (const ctx of contexts) {
        const key = contextKey(ctx);
        const cached = showCache.get(ctx.tabId);
        const ids = cached?.key === key ? cached.ids : evaluateShow(ctx);
        showCache.set(ctx.tabId, { key, ids });
        if (ids.length > 0) result[ctx.tabId] = ids;
      }
      return result;
    },
    async build(ctx, buttonId) {
      const group = groupById.get(buttonId);
      runsByButton.delete(runKey(ctx.tabId, buttonId));
      if (!group) return [];
      let items: unknown;
      try {
        items = await group.items(ctx, niwa);
      } catch (err) {
        console.log(`[bun] hoverButtons[${buttonId}].items failed: ${String(err)}`);
        return [];
      }
      if (!Array.isArray(items)) {
        console.log(`[bun] ignoring hoverButtons[${buttonId}].items result: not an array`);
        return [];
      }
      generation++;
      const runs = new Map<string, HoverButtonItem["run"]>();
      const entries: HoverButtonEntry[] = [];
      for (const item of items) {
        if (!isValidItem(item)) {
          console.log(`[bun] ignoring invalid hoverButtons[${buttonId}] item: ${String(item)}`);
          continue;
        }
        const id = `${generation}-${entries.length}`;
        runs.set(id, item.run);
        entries.push({
          id,
          label: item.label ?? "",
          html: item.html ?? "",
          content: contentOf(item.content),
          tooltip: item.tooltip ?? "",
        });
      }
      runsByButton.set(runKey(ctx.tabId, buttonId), runs);
      // 閉じたタブぶんは誰も消しにこないので、古い順に上限で打ち切る。runは設定の関数を
      // 掴んでおり、showCacheのエントリと違って放っておける大きさではない
      for (const key of runsByButton.keys()) {
        if (runsByButton.size <= MAX_RETAINED_BUTTONS) break;
        runsByButton.delete(key);
      }
      return entries;
    },
    async run(tabId, buttonId, entryId) {
      const handler = runsByButton.get(runKey(tabId, buttonId))?.get(entryId);
      if (!handler) return;
      try {
        await handler();
      } catch (err) {
        console.log(`[bun] hoverButtons[${buttonId}] item failed: ${String(err)}`);
      }
    },
  };
}

/** `niwa tab hover list`の答え。タブ`tabId`で今帯を張るボタンと、その項目を並べる */
export async function listHoverButtons(
  config: { hoverButtons: ResolvedHoverButtonConfig[]; hoverButtonsHandle: HoverButtonsHandle },
  source: TabContextSource,
  tabId: TabId,
): Promise<HoverButtonListEntry[]> {
  const ctx = hoverButtonContextOf(source, tabId);
  const activeIds = new Set(config.hoverButtonsHandle.activeIdsByTab([ctx])[tabId] ?? []);
  const entries: HoverButtonListEntry[] = [];
  for (const button of config.hoverButtons) {
    if (!activeIds.has(button.id)) continue;
    entries.push({
      id: button.id,
      position: button.position,
      items: await config.hoverButtonsHandle.build(ctx, button.id),
    });
  }
  return entries;
}
