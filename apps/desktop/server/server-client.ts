// サーバー（apps/server、ADR 0011）へ繋ぐ。ソケットとフレームはRust拡張の`ServerConnection`が持ち、
// helloと制御チャネルの呼び出しはpackages/protocol/src/client.tsが組む。

import { AppInfo, ServerConnection, type TermSession } from "niwaterm-native";
import {
  type Client,
  type ClientOptions,
  connectClient,
} from "../../../packages/protocol/src/client";
import { SERVER_SHUTDOWN } from "../../../packages/protocol/src/lifecycle";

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
  /**
   * サーバーのPCの`localhost:<port>`への中継を手元の127.0.0.1で待ち受け、そのポートを返す（packages/protocol/rust/src/tunnel.rs）。
   * 開けなければ例外
   */
  openTunnel(port: number): number;
}

/** 端末のストリームのチャネル番号の上限（フレームのチャネルはu32） */
const MAX_CHANNEL = 0xffffffff;

/** 別のPCのサーバー（`host:port`）を指す、`ServerConnection`の接続先 */
export function tcpTarget(address: string): string {
  return `tcp://${address}`;
}

/**
 * `target`（unix domain socketのパスか`tcpTarget`）で待ち受けるサーバーへ繋ぐ。繋げない・断られたら失敗する
 */
export async function connectServer(
  target: string,
  options: ServerClientOptions,
): Promise<ServerClient> {
  const native = new ServerConnection(target);
  let client: Client;
  try {
    client = await connectClient(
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
  } catch (err) {
    // TCPは裏で繋ぐので、繋げなかったことは閉じた接続としてしか見えない。理由はRust側が持っている
    const reason = native.error();
    if (reason !== null) throw new Error(reason, { cause: err });
    throw err;
  }
  let lastChannel = 0;

  return {
    ...client,
    openTunnel: (port) => native.openTunnel(port),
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

/**
 * `socketPath`のサーバーに、状態を保存して止まるよう頼む。端末の複製を持たない接続で頼むので、
 * libghostty-vtの版が違って複製を持つGUIとしては繋げない古いサーバーにも頼める（プロトコルの版が違えば失敗する）
 */
export async function requestServerShutdown(socketPath: string): Promise<void> {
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
    { client: "gui", vt: null, log: () => {} },
  );
  try {
    await client.call(SERVER_SHUTDOWN);
  } finally {
    client.close();
  }
}

/** `socketPath`でサーバーが待ち受けているか */
export function serverListening(socketPath: string): boolean {
  try {
    new ServerConnection(socketPath).close();
    return true;
  } catch {
    return false;
  }
}

/** 古いサーバーが止まり終えるまで待つ上限。サーバーは端末のシェルが終わるのを猶予（3秒）まで待ってから止まる */
const STOP_TIMEOUT_MS = 15_000;
const KILL_TIMEOUT_MS = 5_000;

async function waitUntilStopped(socketPath: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (serverListening(socketPath)) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
}

/**
 * アプリを更新する前の古いサーバーを止める。状態を保存して止まるよう頼み、頼めない（プロトコルの版が違う）か
 * 止まらなければ、状態ディレクトリの記録にあるサーバーを強制終了する。端末に残ったプロセスは、
 * 次に起動したサーバーが記録をもとに片付ける
 */
export async function stopOutdatedServer(
  socketPath: string,
  log: (message: string) => void,
): Promise<void> {
  try {
    await requestServerShutdown(socketPath);
    if (await waitUntilStopped(socketPath, STOP_TIMEOUT_MS)) return;
    log("古いサーバーが止まらないので強制終了します");
  } catch (err) {
    log(`古いサーバーに止まるよう頼めないので強制終了します（${String(err)}）`);
  }
  try {
    AppInfo.killRecordedServer();
  } catch (err) {
    log(`古いサーバーを強制終了できません: ${String(err)}`);
  }
  await waitUntilStopped(socketPath, KILL_TIMEOUT_MS);
}
