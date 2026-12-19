// テスト用の端末セッション。PTYを起動せず、何も描かない

import type { TerminalSession } from "../../../../packages/core/terminal-session";

export function fakeSession(): TerminalSession {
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
