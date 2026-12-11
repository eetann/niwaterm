import { APP_VARIANT } from "./app-variant.generated";
import { getWslBridgePort, ipcSocketPath } from "./ipc-server";

/**
 * niwaterm CLIが接続先をこのインスタンスへ固定するための環境変数
 * （devビルドと普段遣いビルドを同時に動かした際の混線防止）
 */
export function cliConnectionEnv(): Record<string, string> {
  return {
    NIWATERM_SOCKET: ipcSocketPath(),
    NIWATERM_BRIDGE_PORT: String(getWslBridgePort() ?? ""),
    NIWATERM_APP_VARIANT: APP_VARIANT,
  };
}
