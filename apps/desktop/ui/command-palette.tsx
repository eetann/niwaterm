// コマンドパレット。nsh-baseのCommand（文字を打つと名前・検索語で絞り込む）をDialogへ入れて出す。
// 項目の組み立てはcommand-palette-items.ts、選んだ後の処理は呼び出し側が持つ。

import { keymap, signal, Text, View } from "nsh";
import { Command, type CommandRef, Dialog } from "nsh/base";
import { Icon, lucideIcon, CircleQuestionMark } from "./icons";
import { type PaletteItem, shownPaletteIds, stepPaletteHighlight } from "./command-palette-items";
import { INPUT_SELECTION } from "./input-selection";

export interface CommandPaletteProps {
  items: () => PaletteItem[];
  onSelect: (item: PaletteItem) => void;
  /** 閉じた（Escape・外側のクリック）。選んだ後に呼ばれることもあるので、何度呼ばれてもよいようにする */
  onDismiss: () => void;
}

function PaletteRow(props: { item: PaletteItem | undefined }) {
  const item = props.item;
  if (!item) return <View />;
  return (
    <View class="flex-row items-center gap-2">
      <Icon
        icon={lucideIcon(item.icon) ?? CircleQuestionMark}
        color={item.danger ? "warning" : "muted-foreground"}
      />
      <View class="flex-1">
        <Text class="text-sm text-popover-foreground">{item.label}</Text>
        <Text class="line-clamp-1 text-xs text-muted-foreground">{item.description}</Text>
      </View>
      <If when={item.shortcut}>
        {(shortcut) => <Text class="text-xs text-muted-foreground">{shortcut()}</Text>}
      </If>
    </View>
  );
}

export function CommandPalette(props: CommandPaletteProps) {
  const byId = () => new Map(props.items().map((item) => [item.id, item]));
  const command = signal<CommandRef | null>(null);
  const query = signal("");
  const highlighted = signal<string | null>(null);
  // nsh-baseのCommandは↑↓でしか動かないので、C-n/C-pはここで拾ってハイライトを動かす。
  // 検索欄が入力に使うキーなので、フォーカス中の欄より先に取る（overFocused）
  const move = (by: 1 | -1) => {
    const shown = shownPaletteIds(props.items(), query());
    const next = stepPaletteHighlight(shown, highlighted(), by);
    if (next !== null) command()?.highlight(next);
  };
  const keyOptions = { when: "always", overFocused: true, repeat: true } as const;
  keymap.bind("ctrl+n", () => move(1), keyOptions);
  keymap.bind("ctrl+p", () => move(-1), keyOptions);
  return (
    // 中央に置くと候補の数で高さが変わるたびに上端が上下するので、上端を画面の上から決まった距離に置く
    <Dialog
      animation="none"
      class="mx-auto mt-24 mb-auto w-xl overflow-hidden rounded-lg border border-border bg-popover shadow-lg"
      backdropClass="bg-background/40"
      accessibilityLabel="コマンドパレット"
      onOpenChange={(e) => {
        if (!e.open) props.onDismiss();
      }}
    >
      <Command
        ref={(ref) => {
          command.set(ref);
        }}
        autoFocus
        placeholder="コマンドを検索..."
        accessibilityLabel="コマンド"
        items={props.items().map((item) => ({
          id: item.id,
          label: item.label,
          keywords: item.keywords,
          group: item.group,
        }))}
        searchBarClass="border-b border-border px-3 py-2"
        searchClass={`text-sm text-popover-foreground ${INPUT_SELECTION}`}
        listClass="max-h-96 p-1"
        itemClass="cursor-pointer rounded-sm px-2 py-1.5 focus:bg-accent"
        groupClass="px-2 pt-2 pb-1 text-xs text-muted-foreground"
        separatorClass="h-px bg-border"
        empty={
          <Text class="px-3 py-6 text-center text-sm text-muted-foreground">
            該当するコマンドがありません
          </Text>
        }
        renderItem={(entry) => <PaletteRow item={byId().get(entry.id)} />}
        onQueryChange={(e) => {
          query.set(e.query);
        }}
        onHighlightChange={(e) => {
          highlighted.set(e.highlighted);
        }}
        onSelect={(e) => {
          const item = byId().get(e.id);
          if (item) props.onSelect(item);
        }}
        onCancel={() => props.onDismiss()}
      />
    </Dialog>
  );
}
