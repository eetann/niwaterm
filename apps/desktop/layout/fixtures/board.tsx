// BoardViewのテスト用のアプリ。PTYを起動せず、起動したら1度タイルを分割する
import { mount, View } from "nsh";
import { Window } from "nsh/desktop";
import { createLocalAppState } from "./local-app-state";
import { BoardView } from "../BoardView";
import { fakeSession } from "./fake-session";

function App() {
  const app = createLocalAppState({ createSession: fakeSession });
  setTimeout(() => {
    const tileId = app.manager.getFocusedTileId();
    if (tileId) app.manager.splitTile(tileId, "horizontal");
  }, 0);
  return (
    <View class="flex-1">
      <BoardView
        app={app}
        fontSize={() => null}
        lineHeight={() => null}
        holdInput={() => false}
        onHeldKey={() => {}}
      />
    </View>
  );
}

mount(() => (
  <Window id="main" title="board">
    <App />
  </Window>
));
