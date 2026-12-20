// サーバーの端末（PTY＋正本）の番号と、端末の出来事の配り先。端末そのものはRust側の端末ごとのスレッドが持つ。
// 起動・終了はモデル（session.tsの端末セッション）が行い、クライアントは制御の呼び出しで端末を
// チャネルへ結び付ける。出力・入力は制御チャネルを通らず、結び付けたチャネルを流れる
// （packages/protocol/src/terminal.ts）

import type { Handler } from "../../../packages/protocol/src/rpc";

export interface TerminalHost {
  spawnTerminal(id: string, options: string): void;
  killTerminal(id: string): void;
  attachTerminal(conn: number, id: string, channel: number): void;
  detachTerminal(conn: number, channel: number): void;
}

export interface TerminalInfo {
  id: string;
  title: string;
  pwd: string;
}

/** 端末の出来事を受け取る。`exit`・`spawnFailed`が最後。閉じた（`kill`した）後は何も届かない */
export type TerminalListener = (event: TerminalEvent) => void;

export interface Terminals {
  /** シェルを起動し、端末の番号を返す。起動の成否は`listener`へ`spawned`・`spawnFailed`で届く */
  spawn(options: SpawnTerminalOptions, listener: TerminalListener): string;
  /**
   * 端末を閉じる。シェルが動いていれば止める。シェルが終わっても閉じるまでは画面が残り、
   * 案内の書き足し・画面の取得・attachができる
   */
  kill(id: string): void;
  /** クライアントが呼ぶ制御の呼び出し */
  handlers: Record<string, Handler>;
  /** Rust側から端末の出来事（JSONの`TerminalEvent`）を受ける */
  event(id: string, text: string): void;
  /** 閉じていない端末の数 */
  count(): number;
}

const MAX_U32 = 0xffffffff;

function record(params: unknown): Record<string, unknown> {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw new Error("params must be an object");
  }
  return params as Record<string, unknown>;
}

function channelOf(params: Record<string, unknown>): number {
  const value = params["channel"];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_U32) {
    throw new Error(`channel must be an integer from 1 to ${MAX_U32}`);
  }
  return value;
}

interface Entry {
  info: TerminalInfo;
  listener: TerminalListener;
}

export function createTerminals(host: TerminalHost): Terminals {
  const terminals = new Map<string, Entry>();
  let next = 0;

  function existing(params: Record<string, unknown>): string {
    const id = params["id"];
    if (typeof id !== "string" || !terminals.has(id)) {
      throw new Error(`no such terminal: ${String(id)}`);
    }
    return id;
  }

  return {
    spawn(options, listener) {
      next += 1;
      const id = `t${next}`;
      terminals.set(id, { info: { id, title: "", pwd: "" }, listener });
      host.spawnTerminal(id, JSON.stringify(options));
      return id;
    },
    kill(id) {
      if (!terminals.delete(id)) return;
      host.killTerminal(id);
    },
    handlers: {
      // 同じチャネルへattachし直すと、前の端末は外れる
      "terminal.attach": (raw, { conn }) => {
        const params = record(raw);
        host.attachTerminal(conn, existing(params), channelOf(params));
        return null;
      },
      "terminal.detach": (raw, { conn }) => {
        host.detachTerminal(conn, channelOf(record(raw)));
        return null;
      },
      "terminal.list": () => [...terminals.values()].map((e) => e.info),
    },
    count: () => terminals.size,
    event(id, text) {
      const entry = terminals.get(id);
      if (entry === undefined) return;
      const event = JSON.parse(text) as TerminalEvent;
      if (event.type === "spawnFailed") terminals.delete(id);
      if (event.type === "title") entry.info.title = event.title;
      if (event.type === "pwd") entry.info.pwd = event.pwd;
      entry.listener(event);
    },
  };
}
