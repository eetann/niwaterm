import { describe, expect, test } from "bun:test";
import { createPopup } from "./popup";
import type { TerminalSession, TerminalSessionOptions } from "./terminal-session";

interface FakeHandle {
  exit: (code: number | null) => void;
  notices: string[];
  writes: string[];
}

function fakeSessionFactory(handle: { current: FakeHandle | null }) {
  return (opts: TerminalSessionOptions): TerminalSession => {
    const notices: string[] = [];
    const writes: string[] = [];
    handle.current = { exit: (code) => opts.onExit?.(code), notices, writes };
    return {
      write: (data) => {
        writes.push(typeof data === "string" ? data : new TextDecoder().decode(data));
      },
      paste: () => {},
      mouseEvent: () => {},
      resize: () => false,
      setCellSize: () => {},
      setMaxScrollback: () => {},
      scroll: () => {},
      scrollToTop: () => {},
      scrollToBottom: () => {},
      renderState: () => null as unknown as ReturnType<TerminalSession["renderState"]>,
      dumpText: () => "",
      getRunningCommand: () => null,
      showNotice: (text) => notices.push(text),
      setCallbacks: () => {},
      runCommandWhenReady: () => {},
      jumpPrompt: () => false,
      isCopyMode: () => false,
      enterCopyMode: () => {},
      exitCopyMode: () => {},
      handleCopyModeKey: () => false,
      dispose: () => {},
    };
  };
}

function openSpawnedPopup(holdOnExit: boolean | undefined) {
  const handle: { current: FakeHandle | null } = { current: null };
  let seq = 0;
  const popup = createPopup({
    genTabId: () => `tab-${++seq}`,
    onDirty: () => {},
    createSession: fakeSessionFactory(handle),
  });
  popup.open({ command: "echo hi", holdOnExit }, { cols: 80, rows: 24 });
  popup.handleResize(80, 24, 8, 16);
  if (!handle.current) throw new Error("session was not spawned");
  return { popup, session: handle.current };
}

describe("popup holdOnExit", () => {
  test("指定しなければcommandの終了で閉じる", () => {
    const { popup, session } = openSpawnedPopup(undefined);
    session.exit(0);
    expect(popup.snapshot()).toBeNull();
  });

  test("指定するとcommandが終わっても開いたまま終了コードを出す", () => {
    const { popup, session } = openSpawnedPopup(true);
    session.exit(1);
    expect(popup.snapshot()).not.toBeNull();
    expect(session.notices.join("")).toContain("exit code 1");
  });

  test("終了後の次のキー入力はPTYへ送らずに閉じる", async () => {
    const { popup, session } = openSpawnedPopup(true);
    const closed = popup.waitForClose();
    session.exit(0);
    popup.handleInput("q");
    expect(popup.snapshot()).toBeNull();
    expect(session.writes).toEqual([]);
    await closed;
  });

  test("終了前のキー入力はPTYへ送る", () => {
    const { popup, session } = openSpawnedPopup(true);
    popup.handleInput("y");
    expect(session.writes).toEqual(["y"]);
    expect(popup.snapshot()).not.toBeNull();
  });
});
