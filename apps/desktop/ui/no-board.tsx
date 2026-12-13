// Board 0個のワークスペースでタイルの代わりに出す空状態。この画面にはCLIを打つタブも無いため、
// ボタンがBoard 0個の状態から抜ける唯一のGUI操作になる

import { Text, View } from "nsh";
import { CircleQuestionMark, Icon, lucideIcon, Plus } from "./icons";

const LAYOUT_DASHBOARD = lucideIcon("layout-dashboard") ?? CircleQuestionMark;

export interface NoBoardProps {
  /** キーバインドで作る場合の表示（`Ctrl+B C`）。割り当てが無ければundefined */
  newBoardShortcut?: string | undefined;
  onNewBoard: () => void;
}

export function NoBoard(props: NoBoardProps) {
  return (
    <View testID="no-board" class="flex-1 items-center justify-center gap-4 p-6">
      <View class="items-center gap-2">
        <View class="size-10 items-center justify-center rounded-lg bg-muted">
          <Icon icon={LAYOUT_DASHBOARD} color="foreground" size={20} />
        </View>
        <Text class="text-lg font-medium text-foreground">Boardがありません</Text>
        <Text class="max-w-sm text-center text-sm text-muted-foreground">
          このワークスペースのBoardはすべて閉じられています。新しいBoardを作ると作業を再開できます
        </Text>
      </View>
      <View
        testID="no-board-new"
        class="cursor-pointer h-8 flex-row items-center gap-1.5 rounded-md bg-primary px-3 hover:bg-primary/90"
        accessibilityLabel="新しいBoardを作成"
        onPress={() => props.onNewBoard()}
      >
        <Icon icon={Plus} color="primary-foreground" size={16} />
        <Text class="text-sm font-medium text-primary-foreground">新しいBoardを作成</Text>
        <If when={props.newBoardShortcut}>
          {(shortcut) => (
            <View class="rounded-xs bg-primary-foreground/20 px-1">
              <Text class="text-xs text-primary-foreground">{shortcut()}</Text>
            </View>
          )}
        </If>
      </View>
    </View>
  );
}
