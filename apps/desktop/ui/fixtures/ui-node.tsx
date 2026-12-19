// UI部品の描画のテスト用のアプリ。設定から届くのと同じ形の木を、@niwaterm/configの部品の関数で作って描く
import { mount, setTheme, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { defaultAppearance } from "../../../../packages/config/src/appearance";
import { resolveAppearance } from "../../../../packages/core/config-resolve";
import { themeFromAppearance } from "../../theme/app-theme";
import { themeRevision } from "../icons";
import {
  Badge,
  Button,
  Icon,
  Indicator,
  Kbd,
  Menu,
  Progress,
  Row,
  Separator,
  Spinner,
  Stack,
  Text as UiText,
} from "../../../../packages/config/src/ui";
import { UiContentView } from "../ui-node";

function App() {
  const result = signal("none");
  const branch = signal("main");
  const content = () => [
    Row(
      { gap: 2 },
      Icon("git-branch"),
      UiText({ tone: "warning", bold: true }, `branch:${branch()}`),
      Badge({ tone: "success", variant: "solid" }, 3),
      Kbd("Ctrl+B"),
      Separator(),
      Indicator({ tone: "info", pulse: true }),
      Spinner(),
    ),
    Stack(
      { gap: 1 },
      UiText("before ", UiText({ bold: true }, "bold"), " after"),
      Progress({ value: 40 }, "40%"),
      Button({ variant: "solid", icon: "play", onClick: () => result.set("clicked") }, "Run"),
      Button({ icon: "x", tooltip: "閉じる", onClick: () => result.set("icon") }),
      Button({ disabled: true, onClick: () => result.set("disabled") }, "Disabled"),
      Button({ onClick: () => branch.set("dev") }, "Switch"),
      Menu(
        {
          items: [
            {
              label: "Open",
              icon: "folder-open",
              shortcut: "O",
              onSelect: () => result.set("open"),
            },
            "separator",
            { label: "Delete", tone: "destructive", onSelect: () => result.set("delete") },
          ],
        },
        UiText("menu"),
      ),
    ),
    { $ui: "marquee", props: {}, children: ["unknown"] },
    42,
  ];
  return (
    <View class="flex-1 gap-2 bg-background p-4 text-xs text-muted-foreground">
      <Text>{`result:${result()}`}</Text>
      <View
        accessibilityLabel="light"
        onPress={() => {
          const light = resolveAppearance(
            { appearance: { theme: "gruvbox-light" } },
            { resolveBackgroundImage: (value) => value },
          );
          setTheme(themeFromAppearance(light));
          themeRevision.set(themeRevision() + 1);
        }}
      >
        <Text>light</Text>
      </View>
      <UiContentView content={content} />
    </View>
  );
}

setTheme(themeFromAppearance(defaultAppearance));

mount(() => (
  <Window id="main" title="ui-node">
    <App />
  </Window>
));
