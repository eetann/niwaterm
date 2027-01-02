// `niwa server status` / `stop` / `kill` / `autostart`。サーバー（apps/server）自体を扱う。
// `kill`は応答しないサーバーへの最終手段で、サーバーが状態ディレクトリへ書く`server-processes.json`
// （apps/server/src/process_record.rs）を読み、サーバーと端末のシェルのプロセスを止める

import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { AutostartStatus } from "../../../packages/protocol/src/autostart";
import type { ServerStatus } from "../../../packages/protocol/src/lifecycle";

/** `server autostart set`・`show`が出す行 */
export function formatAutostartStatus(status: AutostartStatus): string[] {
  if (!status.enabled) return ["disabled"];
  return status.command === null ? ["enabled"] : ["enabled", `registered: ${status.command}`];
}

/** apps/server/src/process_record.rsの`FILE`と揃える */
export const PROCESS_RECORD_FILE = "server-processes.json";

/** サーバーが状態ディレクトリへ置き、止まるときに消すファイル。killしたときはここで片付ける */
const LEFTOVER_FILES = ["server.sock", "bridge-port", PROCESS_RECORD_FILE];

/** サーバーが止まってSIGHUPが届いた後、端末のセッションに残ったプロセスをSIGKILLで止めるまでの猶予（packages/termの`KILL_GRACE`） */
const KILL_GRACE_MS = 3000;

export interface ProcessRecord {
  pid: number;
  /** 端末のシェルのpid。Unixではセッションの番号を兼ねる */
  sessions: number[];
}

export function parseProcessRecord(text: string): ProcessRecord | null {
  try {
    const value = JSON.parse(text) as { pid?: unknown; sessions?: unknown };
    if (typeof value.pid !== "number" || !Array.isArray(value.sessions)) return null;
    const sessions = value.sessions.filter((s): s is number => typeof s === "number" && s > 0);
    return { pid: value.pid, sessions };
  } catch {
    return null;
  }
}

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (d > 0) return `${d}d${h}h`;
  if (h > 0) return `${h}h${m}m`;
  if (m > 0) return `${m}m`;
  return `${total % 60}s`;
}

export function formatServerStatus(status: ServerStatus, now: number): string[] {
  // 問い合わせたこの接続も数に入っているので、CLIの数からは1つ引く
  let selfSkipped = false;
  const others = status.clients.filter((c) => {
    if (!selfSkipped && c.client === "niwa" && !c.gui) {
      selfSkipped = true;
      return false;
    }
    return true;
  });
  const clients =
    others.length === 0
      ? "none"
      : others.map((c) => (c.gui ? `${c.client} (gui features)` : c.client)).join(", ");
  return [
    `running (pid ${status.pid}, ${status.appVariant} ${status.version})`,
    `uptime: ${formatDuration(now - status.startedAt)}`,
    `socket: ${status.socket}`,
    ...(status.stateDir === null ? [] : [`state: ${status.stateDir}`]),
    `terminals: ${status.terminals}`,
    `clients: ${clients}`,
  ];
}

/** プロセスを調べる・止める手段。OS（WSLからWindowsを扱う場合を含む）で変わるので差し替えられるようにする */
export interface ProcessOps {
  /** `pid`がniwatermのサーバーとして動いているか（使い回された別のプロセスを止めないため） */
  isServer(pid: number): Promise<boolean>;
  /** サーバーを子孫ごと強制終了する */
  killServer(pid: number): Promise<void>;
  /** 端末のシェルのセッションにまだ誰か居るか。Windowsでは常にfalse（Job Objectがサーバーと一緒に止める） */
  sessionAlive(sid: number): boolean;
  killSession(sid: number): void;
}

export type KillOutcome =
  | { kind: "noRecord" }
  | { kind: "killed"; pid: number; serverWasRunning: boolean; killedSessions: number[] };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 記録にあるサーバーを強制終了し、端末のセッションに残ったプロセスを猶予の後に止めて、残ったファイルを片付ける。
 * サーバーが居なくても（落ちた後でも）端末の残りとファイルは片付ける
 */
export async function killFromRecord(
  stateDir: string,
  ops: ProcessOps,
  graceMs = KILL_GRACE_MS,
): Promise<KillOutcome> {
  const path = join(stateDir, PROCESS_RECORD_FILE);
  const record = existsSync(path) ? parseProcessRecord(readFileSync(path, "utf8")) : null;
  if (record === null) return { kind: "noRecord" };
  const serverWasRunning = await ops.isServer(record.pid);
  // サーバーが止まるとPTYが閉じ、シェルへSIGHUPが届く。無視したものだけを猶予の後に止める
  if (serverWasRunning) await ops.killServer(record.pid);
  const deadline = Date.now() + graceMs;
  while (record.sessions.some((s) => ops.sessionAlive(s)) && Date.now() < deadline) {
    await sleep(50);
  }
  const killedSessions = record.sessions.filter((s) => ops.sessionAlive(s));
  for (const s of killedSessions) ops.killSession(s);
  for (const name of LEFTOVER_FILES) {
    try {
      rmSync(join(stateDir, name), { force: true });
    } catch {}
  }
  return { kind: "killed", pid: record.pid, serverWasRunning, killedSessions };
}

function run(argv: string[]): { ok: boolean; stdout: string } {
  try {
    const result = Bun.spawnSync(argv, { stderr: "ignore", windowsHide: true });
    return { ok: result.success, stdout: result.stdout.toString() };
  } catch {
    return { ok: false, stdout: "" };
  }
}

/**
 * セッション`sid`に属するプロセス。macOSは`pgrep`・`pkill`に`-s`が無く、`ps`の`sess`も0しか返さないので、
 * サーバー（packages/termの`session_members`）と同じく`getsid`で調べる
 */
function sessionMembers(sid: number): number[] {
  if (process.platform !== "darwin") {
    return parsePids(run(["pgrep", "-s", String(sid)]).stdout);
  }
  // macOSでkillするときにしか要らないので、ここで読み込む
  const { dlopen, FFIType } = require("bun:ffi") as typeof import("bun:ffi");
  const lib = dlopen("libSystem.B.dylib", {
    getsid: { args: [FFIType.i32], returns: FFIType.i32 },
  });
  try {
    return parsePids(run(["ps", "-axo", "pid="]).stdout).filter(
      (pid) => lib.symbols.getsid(pid) === sid,
    );
  } finally {
    lib.close();
  }
}

function parsePids(stdout: string): number[] {
  return stdout
    .split("\n")
    .map(Number)
    .filter((pid) => pid > 0);
}

/** macOS（とLinux）。サーバーの名前は`ps`で確かめる */
export const unixProcessOps: ProcessOps = {
  async isServer(pid) {
    const { ok, stdout } = run(["ps", "-p", String(pid), "-o", "comm="]);
    return ok && stdout.trim().endsWith("niwaterm-server");
  },
  async killServer(pid) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  },
  sessionAlive(sid) {
    return sessionMembers(sid).length > 0;
  },
  killSession(sid) {
    for (const pid of sessionMembers(sid)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
  },
};

/** Windows（WSLから扱う場合は`.exe`を付けて呼ぶ） */
export function windowsProcessOps(fromWsl: boolean): ProcessOps {
  const exe = (name: string) => (fromWsl ? `${name}.exe` : name);
  return {
    async isServer(pid) {
      const { ok, stdout } = run([exe("tasklist"), "/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]);
      return ok && /"niwaterm-server\.exe"/i.test(stdout);
    },
    async killServer(pid) {
      run([exe("taskkill"), "/PID", String(pid), "/T", "/F"]);
    },
    sessionAlive: () => false,
    killSession() {},
  };
}

/** `check`がtrueを返すまで最大`timeoutMs`待つ。間に合ったか */
export async function waitFor(check: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return true;
    if (Date.now() >= deadline) return false;
    await sleep(100);
  }
}
