import { describe, expect, test } from "bun:test";
import { createTerminals, type TerminalHost } from "./terminals";

function setup() {
  const calls: unknown[][] = [];
  const host: TerminalHost = {
    spawnTerminal: (...args) => calls.push(["spawn", ...args]),
    killTerminal: (...args) => calls.push(["kill", ...args]),
    resizeTerminal: (...args) => calls.push(["resize", ...args]),
    attachTerminal: (...args) => calls.push(["attach", ...args]),
    detachTerminal: (...args) => calls.push(["detach", ...args]),
  };
  const terminals = createTerminals(host);
  const call = (method: string, params?: unknown, conn = 1) =>
    terminals.handlers[method]!(params, { conn });
  return { terminals, calls, call };
}

async function spawned(s: ReturnType<typeof setup>): Promise<string> {
  const result = s.call("terminal.spawn", { cols: 80, rows: 24 }) as Promise<{ id: string }>;
  const id = (s.calls.at(-1) as [string, string])[1];
  s.terminals.event(id, JSON.stringify({ type: "spawned" }));
  return (await result).id;
}

describe("createTerminals", () => {
  test("起動の結果を待ってから番号を返す", async () => {
    const s = setup();
    const result = s.call("terminal.spawn", {
      argv: ["sh"],
      cwd: "/tmp",
      env: { A: "1" },
      cols: 80,
      rows: 24,
    }) as Promise<{ id: string }>;
    expect(s.calls).toEqual([
      [
        "spawn",
        "t1",
        JSON.stringify({ argv: ["sh"], cwd: "/tmp", env: { A: "1" }, cols: 80, rows: 24 }),
      ],
    ]);
    s.terminals.event("t1", JSON.stringify({ type: "spawned" }));
    expect(await result).toEqual({ id: "t1" });
    expect(s.call("terminal.list")).toEqual([{ id: "t1", title: "", pwd: "" }]);
  });

  test("起動に失敗したら呼び出しも失敗する", async () => {
    const s = setup();
    const result = s.call("terminal.spawn", { cols: 80, rows: 24 });
    s.terminals.event("t1", JSON.stringify({ type: "spawnFailed", message: "no shell" }));
    expect(result).rejects.toThrow("no shell");
    expect(s.call("terminal.list")).toEqual([]);
  });

  test("引数の形が違えば起動しない", () => {
    const s = setup();
    expect(s.call("terminal.spawn", { cols: 0, rows: 24 })).rejects.toThrow("cols");
    expect(s.call("terminal.spawn", { cols: 80, rows: 24, argv: [1] })).rejects.toThrow("argv");
    expect(s.call("terminal.spawn", { cols: 80, rows: 24, env: { A: 1 } })).rejects.toThrow("env");
    expect(s.calls).toEqual([]);
  });

  test("タイトル・ディレクトリを覚え、終わった端末は一覧から外す", async () => {
    const s = setup();
    const id = await spawned(s);
    s.terminals.event(id, JSON.stringify({ type: "title", title: "vim" }));
    s.terminals.event(id, JSON.stringify({ type: "pwd", pwd: "file:///tmp" }));
    expect(s.call("terminal.list")).toEqual([{ id, title: "vim", pwd: "file:///tmp" }]);
    s.terminals.event(id, JSON.stringify({ type: "exit", code: 0 }));
    expect(s.call("terminal.list")).toEqual([]);
    expect(() => s.call("terminal.attach", { id, channel: 1 })).toThrow("no such terminal");
  });

  test("attach・detach・resize・killを呼び出した接続ごと伝える", async () => {
    const s = setup();
    const id = await spawned(s);
    s.calls.length = 0;
    s.call("terminal.attach", { id, channel: 3 }, 7);
    s.call("terminal.resize", { id, cols: 100, rows: 30 });
    s.call("terminal.detach", { channel: 3 }, 7);
    s.call("terminal.kill", { id });
    expect(s.calls).toEqual([
      ["attach", 7, id, 3],
      ["resize", id, 100, 30],
      ["detach", 7, 3],
      ["kill", id],
    ]);
  });

  test("制御チャネル（0）へはattachできない", async () => {
    const s = setup();
    const id = await spawned(s);
    expect(() => s.call("terminal.attach", { id, channel: 0 })).toThrow("channel");
  });
});
