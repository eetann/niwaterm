import { describe, expect, test } from "bun:test";
import { createTerminals, type TerminalHost } from "./terminals";

function setup() {
  const calls: unknown[][] = [];
  const host: TerminalHost = {
    spawnTerminal: (id, options) => calls.push(["spawn", id, JSON.parse(options)]),
    killTerminal: (id) => calls.push(["kill", id]),
    attachTerminal: (conn, id, channel) => calls.push(["attach", conn, id, channel]),
    detachTerminal: (conn, channel) => calls.push(["detach", conn, channel]),
  };
  const terminals = createTerminals(host);
  const call = (method: string, params?: unknown, conn = 1) =>
    terminals.handlers[method]!(params, { conn });
  return { terminals, calls, call };
}

describe("createTerminals", () => {
  test("起動した端末に番号を振り、出来事をその端末の受け手へ渡す", () => {
    const s = setup();
    const events: TerminalEvent[] = [];
    const id = s.terminals.spawn({ argv: ["sh"], cols: 80, rows: 24 }, (e) => events.push(e));
    expect(s.calls).toEqual([["spawn", id, { argv: ["sh"], cols: 80, rows: 24 }]]);
    s.terminals.event(id, JSON.stringify({ type: "title", title: "vim" }));
    s.terminals.event(id, JSON.stringify({ type: "pwd", pwd: "file:///tmp" }));
    expect(events.map((e) => e.type)).toEqual(["title", "pwd"]);
    expect(s.call("terminal.list")).toEqual([{ id, title: "vim", pwd: "file:///tmp" }]);
  });

  test("シェルが終わった端末は閉じるまで残り、閉じた後は出来事を渡さない", () => {
    const s = setup();
    const events: TerminalEvent[] = [];
    const a = s.terminals.spawn({ cols: 80, rows: 24 }, (e) => events.push(e));
    s.terminals.event(a, JSON.stringify({ type: "exit", code: 0 }));
    expect(s.call("terminal.list")).toEqual([{ id: a, title: "", pwd: "" }]);
    s.call("terminal.attach", { id: a, channel: 1 });
    s.terminals.kill(a);
    s.terminals.event(a, JSON.stringify({ type: "bell" }));
    expect(events.map((e) => e.type)).toEqual(["exit"]);
    expect(s.call("terminal.list")).toEqual([]);
    expect(s.calls.at(-1)).toEqual(["kill", a]);
    expect(() => s.call("terminal.attach", { id: a, channel: 1 })).toThrow("no such terminal");
  });

  test("起動に失敗した端末は一覧から外す", () => {
    const s = setup();
    const b = s.terminals.spawn({ cols: 80, rows: 24 }, () => {});
    s.terminals.event(b, JSON.stringify({ type: "spawnFailed", message: "no shell" }));
    expect(s.call("terminal.list")).toEqual([]);
  });

  test("attach・detachを呼び出した接続ごと伝える。制御チャネル（0）へはattachできない", () => {
    const s = setup();
    const id = s.terminals.spawn({ cols: 80, rows: 24 }, () => {});
    s.calls.length = 0;
    s.call("terminal.attach", { id, channel: 3 }, 7);
    s.call("terminal.detach", { channel: 3 }, 7);
    expect(s.calls).toEqual([
      ["attach", 7, id, 3],
      ["detach", 7, 3],
    ]);
    expect(() => s.call("terminal.attach", { id, channel: 0 })).toThrow("channel");
  });

  test("知らない端末は止めない", () => {
    const s = setup();
    s.terminals.kill("t99");
    expect(s.calls).toEqual([]);
  });
});
