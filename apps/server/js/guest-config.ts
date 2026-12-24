// 接続先を見ているGUIが送ってきた手元の設定（packages/core/guest-config.ts）を、その接続専用の設定VMで動かす。
// 関数の`niwa.*`はこのサーバーのモデルを触り、ダイアログ・クリップボードなどGUIの機能は送ってきた接続のGUIへ回す。
// その接続から来た`config.*`の呼び出しには、このサーバー自身の設定ではなくゲストの設定で答える

import type { ServerConfig as ServerConfigFunctions } from "../../../packages/core/config-remote";
import type { GuestConfigAnswer, GuestConfigPayload } from "../../../packages/core/guest-config";
import type { Handler } from "../../../packages/protocol/src/rpc";
import type { ServerConfig } from "./config";
import type { ServerNiwa } from "./niwa";

export interface GuestConfigsOptions {
  /** 接続`conn`の設定ファイルを一時ディレクトリへ書き、設定ファイルの絶対パスを返す */
  write(conn: number, payload: GuestConfigPayload): string;
  remove(conn: number): void;
  /** 接続`conn`のゲストの`niwa`。`reload`はゲストの設定を読み直す */
  createNiwa(conn: number, entry: string, reload: () => void): ServerNiwa;
  /** ゲストの設定の関数に答えるもの（ステータスバーの値などは接続`conn`のGUIへ送る） */
  createFunctions(conn: number, niwa: ServerNiwa): ServerConfigFunctions;
  /** 設定ファイルを読み、変わるたびに読み直す */
  load(entry: string, niwa: ServerNiwa, onLoad: () => void): ServerConfig;
}

interface Guest {
  niwa: ServerNiwa;
  functions: ServerConfigFunctions;
  config: ServerConfig;
}

export interface GuestConfigs {
  /** 接続`conn`のゲストの設定を、送られてきたもので読む（読み直す） */
  load(conn: number, payload: GuestConfigPayload): GuestConfigAnswer;
  /** 接続`conn`のゲストの設定の関数。ゲストの設定が無ければnull */
  handlersOf(conn: number): Record<string, (params: unknown) => unknown> | null;
  /** 接続が切れた */
  drop(conn: number): void;
}

export function createGuestConfigs(options: GuestConfigsOptions): GuestConfigs {
  const guests = new Map<number, Guest>();

  function answer(guest: Guest): GuestConfigAnswer {
    const status = guest.config.status();
    return { loaded: status.loaded, error: status.error };
  }

  return {
    load(conn, payload) {
      const entry = options.write(conn, payload);
      const existing = guests.get(conn);
      if (existing) {
        existing.config.reload();
        return answer(existing);
      }
      let config: ServerConfig | null = null;
      const niwa = options.createNiwa(conn, entry, () => config?.reload());
      const functions = options.createFunctions(conn, niwa);
      config = options.load(entry, niwa, () => functions.rebuild());
      const guest: Guest = { niwa, functions, config };
      guests.set(conn, guest);
      return answer(guest);
    },
    handlersOf: (conn) => guests.get(conn)?.functions.handlers ?? null,
    drop(conn) {
      const guest = guests.get(conn);
      if (!guest) return;
      guests.delete(conn);
      guest.config.stop();
      guest.functions.dispose();
      options.remove(conn);
    },
  };
}

/** \`handlers\`（サーバー自身の設定の関数）を、ゲストの設定を持つ接続からの呼び出しならゲストの設定へ回す */
export function routeConfigHandlers(
  handlers: Record<string, (params: unknown) => unknown>,
  guests: Pick<GuestConfigs, "handlersOf">,
): Record<string, Handler> {
  const out: Record<string, Handler> = {};
  for (const [method, handler] of Object.entries(handlers)) {
    out[method] = (params, context) => {
      const guest = guests.handlersOf(context.conn)?.[method];
      return (guest ?? handler)(params);
    };
  }
  return out;
}
