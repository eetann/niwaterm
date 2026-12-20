// GUIが繋ぐサーバーを決め、動いていなければ起動して繋ぐ。サーバーはGUIを閉じても残せるので、
// 起動するたびにまず既に動いているサーバーへ繋いでみる

/** 起動したサーバーが待ち受けを始めるまで待つ上限 */
const START_TIMEOUT_MS = 20_000;
const RETRY_INTERVAL_MS = 100;

export interface ServerLaunchHost<T> {
  /** 環境変数で指定されたソケット。指定されたサーバーは起動しない */
  specifiedSocket(): string | null;
  defaultSocket(): string;
  launch(socket: string): void;
  connect(socket: string): Promise<T>;
  now(): number;
  sleep(ms: number): Promise<void>;
  log(message: string): void;
}

export async function connectOrLaunchServer<T>(host: ServerLaunchHost<T>): Promise<T> {
  const specified = host.specifiedSocket();
  const socket = specified ?? host.defaultSocket();
  try {
    return await host.connect(socket);
  } catch (err) {
    if (specified !== null) throw err;
    host.log(`${socket}にサーバーがいないので起動します（${String(err)}）`);
  }
  host.launch(socket);
  const deadline = host.now() + START_TIMEOUT_MS;
  for (;;) {
    await host.sleep(RETRY_INTERVAL_MS);
    try {
      return await host.connect(socket);
    } catch (err) {
      if (host.now() >= deadline) {
        throw new Error(`起動したサーバーへ繋げません: ${String(err)}`, { cause: err });
      }
    }
  }
}
