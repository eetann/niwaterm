// ブラウザタブのツールバーのテスト用のアプリ。ツールバーで押した操作を`result:`の行へ書き出す
import { mount, setTheme, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { defaultAppearance } from "../../../../packages/config/src/appearance";
import { themeFromAppearance } from "../../theme/app-theme";
import { BrowserToolbar, createBrowserToolbarState } from "../BrowserToolbar";

function App() {
  const result = signal("none");
  const state = createBrowserToolbarState("https://example.com/");
  return (
    <View class="flex-1 bg-background text-xs text-muted-foreground">
      <Text>{`result:${result()}`}</Text>
      <BrowserToolbar
        tabId="tab-1"
        state={state}
        target={() => ({
          goBack: () => result.set("back"),
          goForward: () => result.set("forward"),
          reload: (hard) => result.set(hard ? "hard-reload" : "reload"),
          load: ({ src }) => result.set(`load:${src}`),
        })}
      />
    </View>
  );
}

setTheme(themeFromAppearance(defaultAppearance));

mount(() => (
  <Window id="main" title="toolbar">
    <App />
  </Window>
));
