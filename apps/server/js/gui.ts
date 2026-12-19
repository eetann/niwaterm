// GUIにしか無い機能（packages/core/gui-features.ts）を頼めるクライアント。GUIは繋いだ後に`gui.register`で
// 名乗り、サーバーはそのGUIへ制御チャネルの呼び出しで機能を頼む。

import type { GuiCall } from "../../../packages/core/gui-features";
import { GuiUnavailableError } from "../../../packages/core/ipc-handler";
import { ConnectionClosedError, type Handler } from "../../../packages/protocol/src/rpc";

export interface GuiClients {
  /** クライアントが呼ぶ`gui.register`・`gui.unregister` */
  handlers: Record<string, Handler>;
  /** 頼み先のGUIの機能を呼ぶ。GUIが居なければ`GuiUnavailableError` */
  call: GuiCall;
  disconnected(conn: number): void;
}

export function createGuiClients(
  call: (conn: number, method: string, params: unknown) => Promise<unknown>,
): GuiClients {
  /** 名乗った順。頼み先は最後に名乗ったGUI（複数のGUIの間の調停はまだ持たない） */
  const registered: number[] = [];

  function remove(conn: number): void {
    const index = registered.indexOf(conn);
    if (index >= 0) registered.splice(index, 1);
  }

  return {
    handlers: {
      "gui.register": (_params, { conn }) => {
        remove(conn);
        registered.push(conn);
        return null;
      },
      "gui.unregister": (_params, { conn }) => {
        remove(conn);
        return null;
      },
    },
    async call(method, params) {
      const conn = registered.at(-1);
      if (conn === undefined) throw new GuiUnavailableError();
      try {
        return await call(conn, method, params);
      } catch (err) {
        // 頼んでいる間にGUIが閉じたのは、初めから居なかったのと同じに扱う
        if (err instanceof ConnectionClosedError) throw new GuiUnavailableError();
        throw err;
      }
    },
    disconnected: remove,
  };
}
