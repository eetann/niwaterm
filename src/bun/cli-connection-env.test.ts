import { expect, test } from "bun:test";
import { APP_VARIANT } from "./app-variant.generated";
import { cliConnectionEnv } from "./cli-connection-env";
import { getWslBridgePort, ipcSocketPath } from "./ipc-server";

test("cliConnectionEnvはこのインスタンスのソケット・ブリッジのポート・アプリ名を指す", () => {
  expect(cliConnectionEnv()).toEqual({
    NIWATERM_SOCKET: ipcSocketPath(),
    NIWATERM_BRIDGE_PORT: String(getWslBridgePort() ?? ""),
    NIWATERM_APP_VARIANT: APP_VARIANT,
  });
});
