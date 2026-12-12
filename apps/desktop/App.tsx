import { mount, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppInfo, TerminalPane } from "niwaterm-native";

const variant = AppInfo.variant();

function App() {
  return (
    <View class="flex-1 gap-2 p-2 bg-background">
      <Text class="text-foreground text-sm">{variant}</Text>
      <TerminalPane />
    </View>
  );
}

mount(() => (
  <Window id="main" title={variant}>
    <App />
  </Window>
));
