// サーバー（apps/server、ADR 0011）へ繋ぐ。ソケットとフレームはRust拡張の`ServerConnection`が持ち、
// helloと制御チャネルの呼び出しはpackages/protocol/src/client.tsが組む。

import { AppInfo, ServerConnection, type TermSession } from "niwaterm-native";
import {
  type Client,
  type ClientOptions,
  connectClient,
} from "../../../packages/protocol/src/client";

export type ServerClientOptions = Omit<ClientOptions, "client" | "vt">;

/** 複製を作るときの大きさ。最初のスナップショットが届くまでの空の画面に使う */
export interface ReplicaOptions {
  cols: number;
  rows: number;
  maxScrollback?: number;
}

/** サーバーの端末へattachした複製 */
export interface AttachedTerminal {
  /** 描画・選択・入力の口。出力は`pump`で当てる */
  native: TermSession;
  /** サーバーから外して複製を閉じる */
  detach(): void;
}

export interface ServerClient extends Client {
  /**
   * サーバーの端末`terminalId`（モデルのタブの`terminalId`）の複製を作り、`terminal.attach`で結び付ける。
   * 複製はスナップショット→続きの出力の順で正本に追い付く（ADR 0012）
   */
  attachTerminal(terminalId: string, options: ReplicaOptions): Promise<AttachedTerminal>;
}

/** 端末のストリームのチャネル番号の上限（フレームのチャネルはu32） */
const MAX_CHANNEL = 0xffffffff;

/** `socketPath`で待ち受けるサーバーへ繋ぐ。繋げない・断られたら失敗する */
export async function connectServer(
  socketPath: string,
  options: ServerClientOptions,
): Promise<ServerClient> {
  const native = new ServerConnection(socketPath);
  const client = await connectClient(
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
  let lastChannel = 0;

  return {
    ...client,
    async attachTerminal(terminalId, replicaOptions) {
      // 閉じたチャネルの番号は使い回さない。サーバーから行き違いに届く前の端末の出力を、新しい複製へ混ぜないため
      if (lastChannel >= MAX_CHANNEL) throw new Error("no channel is left for terminals");
      lastChannel += 1;
      const channel = lastChannel;
      // サーバーが結び付けてすぐにスナップショットを送るので、受け口を先に開く
      const replica = native.openReplica(channel, replicaOptions);
      try {
        await client.call("terminal.attach", { id: terminalId, channel });
      } catch (err) {
        replica.close();
        throw err;
      }
      let detached = false;
      return {
        native: replica,
        detach() {
          if (detached) return;
          detached = true;
          replica.close();
          client.call("terminal.detach", { channel }).catch((err: unknown) => {
            options.log(`端末${terminalId}をdetachできませんでした: ${String(err)}`);
          });
        },
      };
    },
  };
}
