import { describe, expect, test } from "./testing";
import { createPopup, decodeCapturedStdout } from "./popup";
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

function openPendingPopup() {
  const handle: { current: FakeHandle | null } = { current: null };
  let seq = 0;
  const popup = createPopup({
    genTabId: () => `tab-${++seq}`,
    onDirty: () => {},
    createSession: fakeSessionFactory(handle),
  });
  popup.open({}, { cols: 80, rows: 24 });
  return { popup, handle };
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
    expect(popup.snapshot()?.exited).toBe(true);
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

describe("popup 起動前の入力", () => {
  test("起動前に届いた入力は捨てず、起動直後にPTYへ書く", () => {
    const { popup, handle } = openPendingPopup();
    popup.handleInput("echo hi");
    popup.handleInput("\r");
    expect(handle.current).toBeNull();

    popup.handleResize(80, 24, 8, 16);
    expect(handle.current?.writes).toEqual(["echo hi\r"]);
  });

  test("起動前に閉じたポップアップの入力は、次に開いたポップアップへ持ち越さない", () => {
    const { popup, handle } = openPendingPopup();
    popup.handleInput("echo hi");
    popup.close();
    popup.open({}, { cols: 80, rows: 24 });
    popup.handleResize(80, 24, 8, 16);
    expect(handle.current?.writes).toEqual([]);
  });
});

function encodeUtf16Le(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    bytes[i * 2] = text.charCodeAt(i) & 0xff;
    bytes[i * 2 + 1] = text.charCodeAt(i) >> 8;
  }
  return bytes;
}

describe("decodeCapturedStdout", () => {
  test("BOM付きUTF-16LE（Windows PowerShell 5.1のリダイレクト）を読める", () => {
    const body = encodeUtf16Le("選択した行\r\n");
    const bytes = new Uint8Array([0xff, 0xfe, ...body]);
    expect(decodeCapturedStdout(bytes)).toBe("選択した行\r\n");
  });

  test("UTF-8はBOMの有無によらずそのまま読める", () => {
    const body = new TextEncoder().encode("選択した行\n");
    expect(decodeCapturedStdout(body)).toBe("選択した行\n");
    expect(decodeCapturedStdout(new Uint8Array([0xef, 0xbb, 0xbf, ...body]))).toBe("選択した行\n");
  });

  test("空のファイルは空文字列", () => {
    expect(decodeCapturedStdout(new Uint8Array())).toBe("");
  });
});

describe("popupのサイズ・表示", () => {
  function openPopup() {
    const { popup, handle } = openPendingPopup();
    popup.handleResize(80, 24, 8, 16);
    return { popup, handle };
  }

  test("開いたときに指定した幅・高さのパーセントをそのまま返す", () => {
    const handle: { current: FakeHandle | null } = { current: null };
    const popup = createPopup({
      genTabId: () => "tab-1",
      onDirty: () => {},
      createSession: fakeSessionFactory(handle),
    });
    popup.open({ width: 90, height: 60 }, { cols: 80, rows: 24 });
    expect(popup.snapshot()).toEqual({
      tabId: "tab-1",
      visible: true,
      width: 90,
      height: 60,
      exited: false,
    });
  });

  test("枠の移動・リサイズは、ウィンドウからはみ出さない値へ直す", () => {
    const { popup } = openPopup();
    expect(popup.setGeometry({ x: 80, y: 10, width: 50, height: 50 })).toBe(true);
    const state = popup.snapshot();
    expect((state?.x ?? 0) + (state?.width ?? 0)).toBeLessThanOrEqual(100);
    expect(state?.y).toBe(10);
  });

  test("数値でない枠は受け付けず、今の枠を保つ", () => {
    const { popup } = openPopup();
    popup.setGeometry({ x: 10, y: 10, width: 50, height: 50 });
    const before = popup.snapshot();
    expect(popup.setGeometry({ x: NaN, y: 0, width: 50, height: 50 })).toBe(false);
    expect(popup.snapshot()).toEqual(before);
  });

  test("閉じて開き直すと、動かした枠は引き継がない", () => {
    const { popup } = openPopup();
    popup.setGeometry({ x: 10, y: 10, width: 50, height: 50 });
    popup.close();
    popup.open({}, { cols: 80, rows: 24 });
    expect(popup.snapshot()?.x).toBeUndefined();
    expect(popup.snapshot()?.width).toBeUndefined();
  });

  test("表示の切り替えは中身を保ったまま隠し、開いていなければnull", () => {
    const { popup } = openPopup();
    expect(popup.toggleVisibility()).toBe(false);
    expect(popup.snapshot()?.visible).toBe(false);
    expect(popup.toggleVisibility()).toBe(true);
    popup.close();
    expect(popup.toggleVisibility()).toBeNull();
  });

  test("既に開いていれば、2つ目は開かない", () => {
    const { popup } = openPopup();
    expect(popup.open({}, { cols: 80, rows: 24 })).toBeNull();
  });
});

describe("popupの昇格", () => {
  test("サイズが届く前でも、継承したサイズでPTYを起動して渡す", async () => {
    const { popup } = openPendingPopup();
    const closed = popup.waitForClose();
    const promoted = popup.takeForPromotion();
    expect(promoted?.cols).toBe(80);
    expect(promoted?.rows).toBe(24);
    expect(popup.snapshot()).toBeNull();
    expect(await closed).toBeUndefined();
  });

  test("開いていなければnull", () => {
    const { popup } = openPendingPopup();
    popup.close();
    expect(popup.takeForPromotion()).toBeNull();
  });
});
