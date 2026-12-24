// 端末の右クリックメニュー。選択があるときだけ開き、コピーと設定のmouse.selectionMenuの項目を並べる。
// 選択が無いときは開かず、右クリックはマウスを掴むTUIへそのまま渡る。

import { signal, Text, untracked } from "nsh";
import { ContextMenu, MenuItem, MenuSeparator } from "nsh/base";
import type { JSX } from "nsh/jsx-runtime";
import type { SelectionMenuEntry } from "../../../packages/core/selection-menu";
import { tileIdForTabOrFocused } from "../../../packages/core/tab-context";
import { describeTab, tabSharePrompt } from "../../../packages/core/tab-info";
import type { AppConfig } from "../config/app-config";
import { copyToClipboard } from "../terminal/clipboard";
import { historyTotalOf, selectedTextOf, selectionRangeOf } from "../terminal/session";
import type { AppState } from "./app-state";

const MENU_CLASS = "min-w-40 rounded-md border border-border bg-popover p-1 shadow-md";
const MENU_ITEM_CLASS = "cursor-pointer rounded-sm px-2 py-1 hover:bg-accent focus:bg-accent";

export interface TerminalMenuProps {
  app: AppState;
  config?: AppConfig;
  /** 右クリックされたタブ */
  tabId: () => string;
  /** そのタブの端末セッション。起動前はnull */
  sessionId: () => number | null;
  /** 閉じたら端末へ入力を戻す */
  onClose: () => void;
  children: JSX.Element;
}

function MenuText(props: { children: string }) {
  return <Text class="text-xs text-popover-foreground">{props.children}</Text>;
}

export function TerminalMenu(props: TerminalMenuProps) {
  const open = signal(false);
  const text = signal("");
  const range = signal<ReturnType<typeof selectionRangeOf>>(null);
  // 選択の先頭から最下行までの行数（`tab capture --lines`の数え方）。開いた時点で数えるので、
  // 後から出力が増えるとcaptureの範囲は選択の先頭より後ろから始まる
  const linesFromSelection = signal<number | null>(null);
  const items = signal<SelectionMenuEntry[]>([]);
  // 組み立て中に閉じて開き直されたとき、前の結果で上書きしないための世代
  const generation = signal(0);

  const show = () => {
    const id = props.sessionId();
    const selected = id === null ? null : selectedTextOf(id);
    if (!selected) return;
    const tabId = props.tabId();
    const current = generation() + 1;
    generation.set(current);
    text.set(selected);
    const selection = id === null ? null : selectionRangeOf(id);
    range.set(selection);
    const total = id === null ? null : historyTotalOf(id);
    linesFromSelection.set(
      selection && total !== null ? Math.max(total - selection.start.y, 1) : null,
    );
    items.set([]);
    open.set(true);
    const handle = props.config?.resolved().selectionMenu;
    if (!handle) return;
    const m = props.app.manager;
    const cwd = m.getTabVar(tabId, "cwd");
    handle
      .build({
        text: selected,
        tabId,
        tileId: tileIdForTabOrFocused(m, tabId),
        cwd: cwd.found ? cwd.value : undefined,
      })
      .then(
        (entries) => {
          if (current === untracked(generation) && untracked(open)) items.set(entries);
        },
        (err: unknown) => console.error(`[selectionMenu] ${String(err)}`),
      );
  };
  const close = () => {
    generation.update((n) => n + 1);
    if (!open()) return;
    open.set(false);
    props.onClose();
  };

  return (
    // ContextMenuは中身を1つのViewで包むので、端末が枠いっぱいに広がるよう伸ばす
    <ContextMenu
      testID="terminal-menu"
      class="flex-1"
      open={open()}
      trigger={props.children}
      popupClass={MENU_CLASS}
      onOpenChange={(e) => {
        if (e.open) show();
        else close();
      }}
    >
      <MenuItem class={MENU_ITEM_CLASS} onSelect={() => copyToClipboard(text())}>
        <MenuText>コピー</MenuText>
      </MenuItem>
      <If when={range()}>
        {(r) => (
          <MenuItem
            class={MENU_ITEM_CLASS}
            onSelect={() =>
              props.app.manager.enterCopyMode(props.tabId(), {
                anchor: r().start,
                cursor: r().end,
              })
            }
          >
            <MenuText>コピーモードで続ける</MenuText>
          </MenuItem>
        )}
      </If>
      <If when={linesFromSelection()}>
        {(lines) => (
          <MenuItem
            class={MENU_ITEM_CLASS}
            onSelect={() => {
              const info = describeTab(props.app.view().workspaces, props.tabId());
              if (info) copyToClipboard(tabSharePrompt(info, lines()));
            }}
          >
            <MenuText>ここからAIに共有するコマンドをコピー</MenuText>
          </MenuItem>
        )}
      </If>
      <If when={items().length > 0}>
        {() => (
          <>
            <MenuSeparator class="my-1 h-px bg-border" />
            <Each of={items()} key={(item) => item.id}>
              {(item) => (
                <MenuItem
                  class={MENU_ITEM_CLASS}
                  onSelect={() => {
                    const handle = props.config?.resolved().selectionMenu;
                    void handle?.run(item().id);
                  }}
                >
                  <MenuText>{item().label}</MenuText>
                </MenuItem>
              )}
            </Each>
          </>
        )}
      </If>
    </ContextMenu>
  );
}
