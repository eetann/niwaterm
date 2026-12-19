// niwa.ui.dialogのテスト用のアプリ。設定から届くのと同じ形の木を開き、閉じた結果を文字で出す
import { mount, setTheme, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { defaultAppearance } from "../../../../packages/config/src/appearance";
import {
  Checkbox,
  Dialog,
  Field,
  Input,
  Text as UiText,
  type UiFormValues,
} from "../../../../packages/config/src/ui";
import type { NiwaUiDialogControl } from "../../../../packages/core/niwa-ui";
import { themeFromAppearance } from "../../theme/app-theme";
import { createUiDialogs } from "../ui-dialog";

const tree = (values: UiFormValues) =>
  Dialog(
    { title: "作る", actions: [{ id: "ok", label: "作成" }, { id: "cancel" }] },
    Field(
      {
        label: "名前",
        error: String(values["name"] ?? "").includes(" ") ? "空白は使えません" : undefined,
      },
      Input({ name: "name", defaultValue: "a" }),
    ),
    Checkbox({ name: "wt", defaultChecked: true }, "ワークツリー"),
    UiText(`changes:${String(values["name"] ?? "")}`),
  );

function App() {
  const result = signal("none");
  const dialogs = createUiDialogs({ refocus: () => {} });
  const open = () => {
    let control: NiwaUiDialogControl | null = null;
    control = dialogs.open("main", {
      kind: "dialog",
      tree: tree({}),
      onChange: (values) => control?.update(tree(values)),
    });
    void control.result.then((r) => result.set(JSON.stringify(r)));
  };
  return (
    <View class="flex-1 gap-2 bg-background p-4 text-xs text-muted-foreground">
      <Text>{`result:${result()}`}</Text>
      <View accessibilityLabel="Open" onPress={open}>
        <Text>Open</Text>
      </View>
      <dialogs.View windowId="main" />
    </View>
  );
}

setTheme(themeFromAppearance(defaultAppearance));

mount(() => (
  <Window id="main" title="ui-dialog">
    <App />
  </Window>
));
