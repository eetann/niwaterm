// BoardViewのテスト用のアプリ。PTYを起動せず、起動したら1度タイルを分割する
import { mount, View } from "nsh";
import { Window } from "nsh/desktop";
import type { TerminalSession } from "../../../../src/core/terminal-session";
import { createAppState } from "../app-state";
import { BoardView } from "../BoardView";

function fakeSession(): TerminalSession {
  return {
    write() {},
    runCommandWhenReady() {},
    paste() {},
    mouseEvent() {},
    isCopyMode: () => false,
    enterCopyMode() {},
    exitCopyMode() {},
    handleCopyModeKey: () => false,
    resize: () => false,
    setCellSize() {},
    setMaxScrollback() {},
    scroll() {},
    scrollToTop() {},
    scrollToBottom() {},
    jumpPrompt: () => false,
    renderState: () => ({
      kind: "terminal",
      html: "",
      paletteCss: null,
      cursorX: 0,
      cursorY: 0,
      cursorVisible: false,
      cursorShape: "block",
      viewportPinned: true,
      viewportOffset: 0,
      mouseTracking: false,
      mouseAnyMotion: false,
      mouseShape: "text",
      copyMode: null,
      kittyPlacements: [],
      kittyImages: [],
      renderHeld: false,
    }),
    dumpText: () => "",
    getRunningCommand: () => null,
    showNotice() {},
    setCallbacks() {},
    dispose() {},
  };
}

function App() {
  const app = createAppState({ createSession: fakeSession, onAllWorkspacesClosed() {} });
  setTimeout(() => {
    const tileId = app.manager.getFocusedTileId();
    if (tileId) app.manager.splitTile(tileId, "horizontal");
  }, 0);
  return (
    <View class="flex-1">
      <BoardView app={app} fontSize={() => null} lineHeight={() => null} />
    </View>
  );
}

mount(() => (
  <Window id="main" title="board">
    <App />
  </Window>
));
