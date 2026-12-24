import { describe, expect, test } from "bun:test";
import type { TerminalSessionOptions } from "../../../packages/core/terminal-session";
import { createServerSessions, type ServerTerminalRenderState, type SessionHost } from "./session";
import type { TerminalListener, Terminals } from "./terminals";

function setup(platform: "linux" | "win32" = "linux") {
  const calls: unknown[][] = [];
  const spawned: Array<{ options: SpawnTerminalOptions; listener: TerminalListener }> = [];
  const terminals: Terminals = {
    spawn(options, listener) {
      spawned.push({ options, listener });
      return "t1";
    },
    kill: (id) => calls.push(["kill", id]),
    handlers: {},
    count: () => spawned.length,
    event() {},
  };
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
    };
  const host: SessionHost = {
    writeTerminal: record("write"),
    writeTerminalBytes: record("writeBytes"),
    pasteTerminal: record("paste"),
    runTerminalCommand: record("run"),
    noticeTerminal: record("notice"),
    setTerminalScrollback: record("scrollback"),
    resizeTerminal: record("resize"),
    captureTerminal: (id, lines) => `${id}:${lines}`,
    log: record("log"),
  };
  const events: unknown[][] = [];
  const create = createServerSessions(host, terminals, platform, (text) =>
    events.push(["clipboard", text]),
  );
  const opts: TerminalSessionOptions = {
    cols: 80,
    rows: 24,
    shell: "sh",
    cwd: "/tmp",
    maxScrollback: 500,
    onExit: (code) => events.push(["exit", code]),
    onBell: () => events.push(["bell"]),
    onPwdChanged: (cwd) => events.push(["pwd", cwd]),
    onRunningCommandChanged: (command) => events.push(["running", command]),
  };
  return { create, opts, calls, spawned, events };
}

describe("createServerSessions", () => {
  test("シェルのコマンドを組み立てて端末を起動し、描画状態に端末の番号を添える", () => {
    const s = setup();
    const session = s.create(s.opts);
    expect(s.spawned[0]?.options).toMatchObject({
      cwd: "/tmp",
      cols: 80,
      rows: 24,
      scrollback: 500,
    });
    expect(s.spawned[0]?.options.argv?.[0]).toBe("sh");
    expect((session.renderState() as ServerTerminalRenderState).terminalId).toBe("t1");
  });

  test("書き込み・貼り付け・コマンド・大きさ・文字の取り出しを端末へ渡す", () => {
    const s = setup();
    const session = s.create(s.opts);
    session.write("ls\r");
    session.write(Uint8Array.of(1, 2));
    session.paste("x");
    session.runCommandWhenReady("make");
    expect(session.resize(80, 24, 8, 18)).toBe(false);
    expect(session.resize(100, 30, 8, 18)).toBe(true);
    session.setMaxScrollback(10);
    expect(session.dumpText({ lines: "all" })).toBe('t1:"all"');
    expect(session.dumpText()).toBe("t1:null");
    expect(s.calls).toEqual([
      ["write", "t1", "ls\r"],
      ["writeBytes", "t1", [1, 2]],
      ["paste", "t1", "x"],
      ["run", "t1", "make", 5000],
      ["resize", "t1", 80, 24, 8, 18],
      ["resize", "t1", 100, 30, 8, 18],
      ["scrollback", "t1", 10],
    ]);
  });

  test("WSLのタブはシェルの起動を長く待つ", () => {
    const s = setup("win32");
    const session = s.create({ ...s.opts, shell: "wsl.exe", cwd: undefined });
    session.runCommandWhenReady("ls");
    expect(s.calls).toEqual([["run", "t1", "ls", 60_000]]);
  });

  test("端末の出来事をコアの通知へ直す", () => {
    const s = setup();
    s.create(s.opts);
    const emit = s.spawned[0]!.listener;
    emit({ type: "bell" });
    emit({ type: "clipboard", text: "yanked" });
    emit({ type: "pwd", pwd: "file:///home/me" });
    emit({ type: "prompt", kind: "outputStart", command: "vim", exitCode: null });
    emit({ type: "prompt", kind: "outputStart", command: "", exitCode: null });
    emit({ type: "prompt", kind: "commandEnd", command: "", exitCode: 0 });
    emit({ type: "prompt", kind: "promptStart", command: "", exitCode: null });
    emit({ type: "exit", code: 3 });
    expect(s.events).toEqual([
      ["bell"],
      ["clipboard", "yanked"],
      ["pwd", "/home/me"],
      ["running", "vim"],
      ["running", null],
      ["exit", 3],
    ]);
  });

  test("起動に失敗したらコード無しで終わったことにする", () => {
    const s = setup();
    s.create(s.opts);
    s.spawned[0]!.listener({ type: "spawnFailed", message: "no shell" });
    expect(s.events).toEqual([["exit", null]]);
  });

  test("閉じたら端末を止め、その後の終了は伝えない", () => {
    const s = setup();
    const session = s.create(s.opts);
    session.dispose();
    session.dispose();
    s.spawned[0]!.listener({ type: "exit", code: 0 });
    expect(s.calls).toEqual([["kill", "t1"]]);
    expect(s.events).toEqual([]);
  });
});
