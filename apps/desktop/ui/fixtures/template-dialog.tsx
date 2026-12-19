// コマンドテンプレートの入力ダイアログのテスト用のアプリ。選択肢のある欄と自由入力の欄を1つずつ持つ
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { PreparedCommandTemplate } from "../../../../packages/core/command-template";
import { CommandTemplateDialog } from "../command-template-dialog";

const template: PreparedCommandTemplate = {
  id: "checkout",
  name: "Checkout",
  description: "ブランチを切り替える",
  command: "git checkout {{branch}} -- {{path}}",
  fields: [
    {
      name: "branch",
      label: "ブランチ",
      placeholder: "",
      quote: true,
      options: [
        { label: "main", value: "main" },
        { label: "feature x", value: "feature x" },
      ],
      error: null,
      initial: "main",
      focus: false,
    },
    {
      name: "path",
      label: "パス",
      placeholder: "src/",
      quote: true,
      options: null,
      error: null,
      initial: "",
      focus: true,
    },
  ],
};

function App() {
  const result = signal("none");
  return (
    <View class="flex-1">
      <Text>{`result:${result()}`}</Text>
      <CommandTemplateDialog
        template={() => template}
        modKeyLabel="Ctrl"
        onSubmit={(values, action) => result.set(`${action}:${values.branch}:${values.path}`)}
        onCancel={() => result.set("cancel")}
      />
    </View>
  );
}

mount(() => (
  <Window id="main" title="template">
    <App />
  </Window>
));
