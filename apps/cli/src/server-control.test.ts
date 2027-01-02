import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  formatAutostartStatus,
  formatServerStatus,
  killFromRecord,
  PROCESS_RECORD_FILE,
  parseProcessRecord,
  type ProcessOps,
  unixProcessOps,
} from "./server-control";

describe("parseProcessRecord", () => {
  test("サーバーが書く形を読み、形が違えばnull", () => {
    expect(parseProcessRecord('{"pid":10,"sessions":[20,30]}')).toEqual({
      pid: 10,
      sessions: [20, 30],
    });
    expect(parseProcessRecord('{"pid":10}')).toBeNull();
    expect(parseProcessRecord("broken")).toBeNull();
  });
});

describe("formatServerStatus", () => {
  test("問い合わせたCLI自身の接続は数えない", () => {
    const lines = formatServerStatus(
      {
        pid: 1,
        appVariant: "niwaterm-wip",
        version: "0.1.0",
        socket: "/s/server.sock",
        stateDir: "/s",
        startedAt: 0,
        clients: [
          { client: "gui", gui: true },
          { client: "niwa", gui: false },
        ],
        terminals: 3,
      },
      (2 * 3600 + 5 * 60) * 1000,
    );
    expect(lines).toEqual([
      "running (pid 1, niwaterm-wip 0.1.0)",
      "uptime: 2h5m",
      "socket: /s/server.sock",
      "state: /s",
      "terminals: 3",
      "clients: gui (gui features)",
    ]);
  });
});

describe("killFromRecord", () => {
  function setup(record: string | null, alive: { server: boolean; sessions: Set<number> }) {
    const dir = mkdtempSync(join(tmpdir(), "niwa-kill-"));
    if (record !== null) writeFileSync(join(dir, PROCESS_RECORD_FILE), record);
    writeFileSync(join(dir, "server.sock"), "");
    const calls: string[] = [];
    const ops: ProcessOps = {
      isServer: async () => alive.server,
      killServer: async (pid) => {
        calls.push(`server ${pid}`);
        // サーバーが止まるとSIGHUPで普通のシェルは終わり、無視したもの（30）だけが残る
        alive.sessions.delete(20);
      },
      sessionAlive: (s) => alive.sessions.has(s),
      killSession: (sid) => {
        calls.push(`session ${sid}`);
        alive.sessions.delete(sid);
      },
    };
    return { dir, ops, calls, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  }

  test("サーバーを止め、猶予の後も残ったセッションを止めてファイルを片付ける", async () => {
    const s = setup('{"pid":10,"sessions":[20,30]}', { server: true, sessions: new Set([20, 30]) });
    try {
      const outcome = await killFromRecord(s.dir, s.ops, 100);
      expect(outcome).toEqual({
        kind: "killed",
        pid: 10,
        serverWasRunning: true,
        killedSessions: [30],
      });
      expect(s.calls).toEqual(["server 10", "session 30"]);
      expect(existsSync(join(s.dir, PROCESS_RECORD_FILE))).toBe(false);
      expect(existsSync(join(s.dir, "server.sock"))).toBe(false);
    } finally {
      s.cleanup();
    }
  });

  test("サーバーが居なければサーバーには触らず、残りだけを片付ける", async () => {
    const s = setup('{"pid":10,"sessions":[30]}', { server: false, sessions: new Set([30]) });
    try {
      const outcome = await killFromRecord(s.dir, s.ops, 0);
      expect(outcome).toMatchObject({ serverWasRunning: false, killedSessions: [30] });
      expect(s.calls).toEqual(["session 30"]);
    } finally {
      s.cleanup();
    }
  });

  test("記録が無ければ何もしない", async () => {
    const s = setup(null, { server: true, sessions: new Set() });
    try {
      expect(await killFromRecord(s.dir, s.ops, 0)).toEqual({ kind: "noRecord" });
      expect(s.calls).toEqual([]);
      expect(existsSync(join(s.dir, "server.sock"))).toBe(true);
    } finally {
      s.cleanup();
    }
  });
});

describe.skipIf(process.platform === "win32")("unixProcessOps", () => {
  test("セッションに残った、別のプロセスグループの背景ジョブまで止める", async () => {
    // detachedでセッションのリーダーになる。set -mで背景ジョブを別のプロセスグループにする
    const shell = Bun.spawn(["sh", "-c", "set -m; sleep 60 & echo $!; wait"], {
      detached: true,
      stdout: "pipe",
      stderr: "ignore",
    });
    try {
      const output = shell.stdout.getReader();
      const { value } = await output.read();
      expect(Number(new TextDecoder().decode(value))).toBeGreaterThan(0);
      expect(unixProcessOps.sessionAlive(shell.pid)).toBe(true);

      unixProcessOps.killSession(shell.pid);
      // 背景ジョブも標準出力を持っているので、両方が終わるまで閉じない
      expect((await output.read()).done).toBe(true);
    } finally {
      unixProcessOps.killSession(shell.pid);
    }
  });
});

describe("formatAutostartStatus", () => {
  test("登録してあれば登録した中身を添える", () => {
    expect(formatAutostartStatus({ enabled: false, command: null })).toEqual(["disabled"]);
    expect(formatAutostartStatus({ enabled: true, command: "x --log y" })).toEqual([
      "enabled",
      "registered: x --log y",
    ]);
  });
});
