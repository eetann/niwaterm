// サーバーの端末（PTY＋正本）を起動・終了し、クライアントのチャネルへ結び付ける制御の呼び出し。
// 端末そのものはRust側の端末ごとのスレッドが持ち、ここは端末の番号と最新のタイトルなどを覚えておく。
// 出力・入力は制御チャネルを通らず、attachで結び付けたチャネルを流れる（packages/protocol/src/terminal.ts）

import type { Handler } from "./rpc";

export interface TerminalHost {
  spawnTerminal(id: string, options: string): void;
  killTerminal(id: string): void;
  resizeTerminal(id: string, cols: number, rows: number): void;
  attachTerminal(conn: number, id: string, channel: number): void;
  detachTerminal(conn: number, channel: number): void;
}

export interface TerminalInfo {
  id: string;
  title: string;
  pwd: string;
}

export interface Terminals {
  handlers: Record<string, Handler>;
  /** Rust側から端末の出来事（JSONの`TerminalEvent`）を受ける */
  event(id: string, text: string): void;
}

interface Pending {
  resolve(): void;
  reject(error: Error): void;
}

const MAX_U16 = 0xffff;
const MAX_U32 = 0xffffffff;

function record(params: unknown): Record<string, unknown> {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw new Error("params must be an object");
  }
  return params as Record<string, unknown>;
}

function integer(params: Record<string, unknown>, key: string, min: number, max: number): number {
  const value = params[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be an integer from ${min} to ${max}`);
  }
  return value;
}

function optionalString(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(`${key} must be a string`);
  return value;
}

function stringArray(params: Record<string, unknown>, key: string): string[] | undefined {
  const value = params[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
    throw new Error(`${key} must be an array of strings`);
  }
  return value;
}

function stringRecord(
  params: Record<string, unknown>,
  key: string,
): Record<string, string> | undefined {
  const value = params[key];
  if (value === undefined) return undefined;
  const entries = typeof value === "object" && value !== null ? Object.entries(value) : null;
  if (
    entries === null ||
    Array.isArray(value) ||
    !entries.every(([, v]) => typeof v === "string")
  ) {
    throw new Error(`${key} must be an object of strings`);
  }
  return value as Record<string, string>;
}

export function createTerminals(host: TerminalHost): Terminals {
  const terminals = new Map<string, TerminalInfo>();
  const pending = new Map<string, Pending>();
  let next = 0;

  function existing(params: Record<string, unknown>): TerminalInfo {
    const id = params["id"];
    const terminal = typeof id === "string" ? terminals.get(id) : undefined;
    if (terminal === undefined) throw new Error(`no such terminal: ${String(id)}`);
    return terminal;
  }

  const handlers: Record<string, Handler> = {
    "terminal.spawn": async (raw) => {
      const params = record(raw);
      const options = {
        argv: stringArray(params, "argv"),
        shell: optionalString(params, "shell"),
        cwd: optionalString(params, "cwd"),
        env: stringRecord(params, "env"),
        cols: integer(params, "cols", 1, MAX_U16),
        rows: integer(params, "rows", 1, MAX_U16),
      };
      next += 1;
      const id = `t${next}`;
      const spawned = new Promise<void>((resolve, reject) => {
        pending.set(id, { resolve, reject });
      });
      host.spawnTerminal(id, JSON.stringify(options));
      await spawned;
      terminals.set(id, { id, title: "", pwd: "" });
      return { id };
    },
    "terminal.kill": (raw) => {
      host.killTerminal(existing(record(raw)).id);
      return null;
    },
    "terminal.resize": (raw) => {
      const params = record(raw);
      const { id } = existing(params);
      host.resizeTerminal(
        id,
        integer(params, "cols", 1, MAX_U16),
        integer(params, "rows", 1, MAX_U16),
      );
      return null;
    },
    // 同じチャネルへattachし直すと、前の端末は外れる
    "terminal.attach": (raw, { conn }) => {
      const params = record(raw);
      const { id } = existing(params);
      host.attachTerminal(conn, id, integer(params, "channel", 1, MAX_U32));
      return null;
    },
    "terminal.detach": (raw, { conn }) => {
      host.detachTerminal(conn, integer(record(raw), "channel", 1, MAX_U32));
      return null;
    },
    "terminal.list": () => [...terminals.values()],
  };

  return {
    handlers,
    event(id, text) {
      const event = JSON.parse(text) as TerminalEvent;
      switch (event.type) {
        case "spawned":
          pending.get(id)?.resolve();
          pending.delete(id);
          return;
        case "spawnFailed":
          pending.get(id)?.reject(new Error(event.message));
          pending.delete(id);
          return;
        case "exit":
          terminals.delete(id);
          return;
        case "title": {
          const t = terminals.get(id);
          if (t !== undefined) t.title = event.title;
          return;
        }
        case "pwd": {
          const t = terminals.get(id);
          if (t !== undefined) t.pwd = event.pwd;
          return;
        }
        case "bell":
        case "prompt":
          return;
      }
    },
  };
}
