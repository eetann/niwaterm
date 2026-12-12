import { mount, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppInfo } from "niwaterm-native";

const variant = AppInfo.variant();

function App() {
  return (
    <View class="flex-1 items-center justify-center gap-2 bg-background">
      <Text class="text-foreground text-lg">{variant}</Text>
      <Text class="text-muted-foreground text-xs">{AppInfo.stateDir()}</Text>
    </View>
  );
}

mount(() => (
  <Window id="main" title={variant}>
    <App />
  </Window>
));
