// サーバー（apps/server、ADR 0011）へ繋ぐ。ソケットとフレームはRust拡張の`ServerConnection`が持ち、
// helloと制御チャネルの呼び出しはpackages/protocol/src/client.tsが組む。

import { AppInfo, ServerConnection } from "niwaterm-native";
import {
  type Client,
  type ClientOptions,
  connectClient,
} from "../../../packages/protocol/src/client";

export type ServerClientOptions = Omit<ClientOptions, "client" | "vt">;

/** `socketPath`で待ち受けるサーバーへ繋ぐ。繋げない・断られたら失敗する */
export async function connectServer(
  socketPath: string,
  options: ServerClientOptions,
): Promise<Client> {
  const native = new ServerConnection(socketPath);
  return connectClient(
    {
      next: async () => {
        const text = await native.next();
        return typeof text === "string" ? text : null;
      },
      send: (text) => native.send(text),
      close: () => native.close(),
    },
    { ...options, client: "gui", vt: AppInfo.vtVersion() },
  );
}
