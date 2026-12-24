// ステータスバーとサイドバーのツールバーのテスト用のアプリ。
// 「Reload」を押すと、設定を保存し直したときと同じく、部品のidを変えずに中身だけを変えた設定へ差し替える
import { mount, setTheme, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type {
  ResolvedSidebarToolbarItem,
  ResolvedStatusBarItem,
  StatusBarValue,
} from "@niwaterm/config";
import { defaultAppearance } from "../../../../packages/config/src/appearance";
import { themeFromAppearance } from "../../theme/app-theme";
import { SidebarToolbar } from "../sidebar-toolbar";
import { StatusBar } from "../status-bar";

const value = (text: string): StatusBarValue => ({
  text,
  html: "",
  content: [],
  tooltip: "",
  color: "",
});

const statusItem = (clickable: boolean): ResolvedStatusBarItem => ({
  id: "right-0",
  kind: "value",
  clickable,
});

const toolbarItem = (over: Partial<ResolvedSidebarToolbarItem>): ResolvedSidebarToolbarItem => ({
  id: "right-0",
  builtin: null,
  icon: "",
  label: "",
  html: "",
  content: [],
  tooltip: "",
  color: "",
  dynamic: false,
  runnable: false,
  action: null,
  ...over,
});

function App() {
  const result = signal("none");
  const statusItems = signal([statusItem(false)]);
  const toolbarItems = signal([toolbarItem({ builtin: "command-palette" })]);
  const reload = () => {
    statusItems.set([statusItem(true)]);
    toolbarItems.set([toolbarItem({ label: "custom", runnable: true })]);
  };
  return (
    <View class="flex-1 bg-background text-xs text-muted-foreground">
      <Text>{`result:${result()}`}</Text>
      <View accessibilityLabel="Reload" onPress={reload}>
        <Text>Reload</Text>
      </View>
      <SidebarToolbar
        state={{
          config: () => ({ visible: true, css: "", sections: { left: [], right: toolbarItems() } }),
          values: () => ({}),
          run: (id) => result.set(`toolbar:${id}`),
          refresh: () => {},
        }}
        onAction={(action) => result.set(`action:${String(action)}`)}
        windowDrag={() => false}
        controlsInset={() => 0}
      />
      <StatusBar
        state={{
          config: () => ({
            visible: true,
            css: "",
            sections: { left: [], center: [], right: statusItems() },
          }),
          values: () => ({ "right-0": value("status") }),
          hidden: () => false,
          ops: {
            refresh: () => ({ ok: true }),
            toggle: () => ({ ok: true, visible: true }),
          },
          run: (id) => result.set(`status:${id}`),
          refresh: () => {},
        }}
        mode={() => "normal"}
      />
    </View>
  );
}

setTheme(themeFromAppearance(defaultAppearance));

mount(() => (
  <Window id="main" title="bars">
    <App />
  </Window>
));
