import { mount, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppInfo, TerminalPane } from "niwaterm-native";

const variant = AppInfo.variant();

function Pane(props: { label: string; renderer: "nsh" | "canvas" }) {
  return (
    <View class="flex-1 gap-1">
      <Text class="text-muted-foreground text-xs">{props.label}</Text>
      <TerminalPane renderer={props.renderer} />
    </View>
  );
}

function App() {
  return (
    <View class="flex-1 gap-2 p-2 bg-background">
      <Text class="text-foreground text-sm">{variant}</Text>
      <View class="flex-1 flex-row gap-2">
        <Pane label="A: nsh Terminal" renderer="nsh" />
        <Pane label="B: Canvas" renderer="canvas" />
      </View>
    </View>
  );
}

mount(() => (
  <Window id="main" title={variant}>
    <App />
  </Window>
));
