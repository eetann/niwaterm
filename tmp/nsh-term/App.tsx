import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Window } from "nsh/desktop";
import { ConfigVm, Shell } from "nsh-term-native";

const base = "C:/Users/eetann/nsh-term/sample-config";
const vm = new ConfigVm(
  `${base}/niwaterm.config.ts`,
  `${base}/node_modules/@niwaterm/config/src/index.ts`,
);

const statusCtx = JSON.stringify({
  windowId: "w1",
  workspaceId: "ws1",
  workspaceName: "niwaterm",
  boardId: null,
  boardName: null,
  tabId: "tab-1",
  cwd: "C:/Users/eetann/nsh-term",
  vars: {},
});

function App() {
  const loaded = signal(vm.load());
  const bar = signal("");
  const log = signal<string[]>([]);
  const say = (line: string) => log.update((l) => [line, ...l].slice(0, 6));
  const refresh = () => bar.set(vm.renderStatusBar(statusCtx));
  refresh();
  setInterval(refresh, 1000);

  const button = (label: string, onPress: () => void) => (
    <Button onPress={onPress} class="px-3 h-7 justify-center rounded-md bg-muted">
      <Text class="text-sm">{label}</Text>
    </Button>
  );

  return (
    <View class="flex-1 p-2 gap-2 bg-background">
      <View class="gap-1">
        <Text class="text-xs">load: {loaded()}</Text>
        <Text class="text-xs">statusBar: {bar()}</Text>
        <View class="flex-row gap-2">
          {button("reload", () => {
            loaded.set(vm.load());
            refresh();
          })}
          {button("keybind g", () => say(`g: ${vm.runKeybind("g")}`))}
          {button("keybind v", () => say(`v: ${vm.runKeybind("v")}`))}
          {button("keybind d", () => say(`d: ${vm.runKeybind("d")}`))}
          {button("selectionMenu", () => say(`menu: ${vm.selectionMenu("C:/tmp/a.txt", 0)}`))}
        </View>
        {() => log().map((l) => <Text class="text-xs">{l}</Text>)}
      </View>
      <Shell ghostty />
    </View>
  );
}

mount(() => (
  <Window id="main" title="nsh proto: terminal">
    <App />
  </Window>
));
