import { expect, test } from "nsh/test";
import { createAppState } from "../layout/app-state";
import { fakeSession } from "../layout/fixtures/fake-session";
import { createAppConfig } from "./app-config";

test("OSで見つけたシェルが、後から届いてもプロファイルに並ぶ", async () => {
  const app = createAppState({ createSession: fakeSession, onAllWorkspacesClosed() {} });
  const config = createAppConfig({
    manager: app.manager,
    platform: "win32",
    configDir: "",
    packageEntry: null,
    getShellRunEnv: () => ({}),
    detectShellProfiles: async () => [
      { id: "powershell", name: "PowerShell", command: "powershell.exe -NoLogo" },
      { id: "wsl-NixOS", name: "WSL: NixOS", command: "wsl.exe -d NixOS" },
    ],
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(config.resolved().shellProfiles.map((p) => p.id)).toEqual(["powershell", "wsl-NixOS"]);
  app.dispose();
});
