// 試作1: ブラウザタブ（WebView）を表示したまま、タブバーの右クリックメニューや
// ポップオーバーがWebViewの上に重なって見えるかを確かめる。
import { mount, signal, Text, View, WebView } from "nsh";
import { Button, ContextMenu, Dialog, MenuItem, Popover } from "nsh/base";
import { Window } from "nsh/desktop";

const popupClass = "min-w-56 rounded-lg border border-border bg-popover p-1 shadow-lg";
const itemClass = "px-2 h-8 justify-center rounded-md hover:bg-muted focus:bg-muted";

function App() {
  const log = signal<string[]>([]);
  const dialog = signal(false);
  const say = (line: string) => log.update((l) => [line, ...l].slice(0, 6));

  const tab = (name: string) => (
    <ContextMenu
      popupClass={popupClass}
      trigger={
        <View class="px-3 h-8 justify-center rounded-md bg-muted">
          <Text>{name}</Text>
        </View>
      }
    >
      {["Split right", "Split down", "Rename", "Move to new window", "Close tab"].map((label) => (
        <MenuItem class={itemClass} onSelect={() => say(`${name}: ${label}`)}>
          <Text>{label}</Text>
        </MenuItem>
      ))}
    </ContextMenu>
  );

  return (
    <View class="flex-1 gap-2 p-2 bg-background">
      <View class="flex-row gap-2 items-center">
        {tab("tab 1 (右クリック)")}
        {tab("tab 2 (右クリック)")}
        <Popover
          popupClass={popupClass}
          trigger={
            <View class="px-3 h-8 justify-center rounded-md bg-muted">
              <Text>Popover（クリック）</Text>
            </View>
          }
        >
          <View class="w-80 h-64 p-3">
            <Text>このポップオーバーがWebViewの上に見えればOK</Text>
          </View>
        </Popover>
        <Button onPress={() => dialog.set(true)} class="px-3 h-8 justify-center rounded-md bg-muted">
          <Text>Dialog（クリック）</Text>
        </Button>
        <Text class="text-sm text-muted-foreground">{() => log()[0] ?? ""}</Text>
      </View>
      <WebView src="https://ghostty.org/" style={{ flex: 1 }} />
      <Dialog
        open={dialog()}
        onOpenChange={(e) => dialog.set(e.open)}
        backdropClass="bg-black/40"
        class="items-center justify-center"
      >
        <View class="w-96 gap-3 rounded-lg border border-border bg-popover p-4 shadow-lg">
          <Text>ウィンドウ内のDialog。WebViewの上に見えればOK</Text>
          <Button onPress={() => dialog.set(false)} class="px-3 h-8 justify-center rounded-md bg-muted">
            <Text>Close</Text>
          </Button>
        </View>
      </Dialog>
    </View>
  );
}

mount(() => (
  <Window id="main" title="nsh proto: webview + menu" width={1100} height={720}>
    <App />
  </Window>
));
