import { mount, View } from "nsh";
import { Window } from "nsh/desktop";
import { LocalShell, TerminalPane } from "shell-native";

const shell = new LocalShell();

// シェルが終わるまで、出力を端末へ流し込み続ける
async function pumpShell() {
  while (await shell.pump());
}
void pumpShell();

function App() {
  return (
    <View class="flex-1">
      <TerminalPane
        session={shell.id()}
        focus={true}
        holdInput={false}
        composeOutside={false}
        onResize={({ cols, rows, cellWidth, cellHeight }) =>
          shell.resize(cols, rows, cellWidth, cellHeight)
        }
      />
    </View>
  );
}

mount(() => <Window id="main">{App}</Window>);
