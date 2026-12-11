import { defaultAppearance, defineConfig, type StatusBarContext } from "@niwaterm/config";
import { clock } from "./parts/clock";

enum Mode {
  Normal = "N",
  Copy = "C",
}

export default defineConfig({
  keybindings: (niwa) => {
    niwa.keybind("d", "split-horizontal");
    niwa.keybind(
      "g",
      () => {
        niwa.popup.open({ width: 90, height: 90, command: "lazygit" });
      },
      { description: "lazygitをポップアップで開く" },
    );
    niwa.keybind("v", async () => {
      const r = await niwa.shell.run("ver");
      niwa.notify({ title: "ver", body: r.stdout });
    });
  },
  appearance: { ...defaultAppearance, fontSize: 14 },
  statusBar: {
    left: [
      "builtin:mode",
      { render: (ctx: StatusBarContext) => `${Mode.Normal} ${ctx.workspaceName}` },
    ],
    center: [{ render: clock, interval: 1000 }],
    right: [
      {
        render: async (ctx, niwa) => {
          const r = await niwa.shell.run("git rev-parse --abbrev-ref HEAD", { cwd: ctx.cwd });
          return { text: r.code === 0 ? r.stdout : "-", tooltip: "branch", color: "#7aa2f7" };
        },
      },
    ],
  },
  mouse: {
    selectionMenu: (selection, niwa) => {
      const path = selection.text.trim();
      const opener = process.platform === "win32" ? "explorer.exe" : "open";
      return [{ label: `${opener}で開く`, run: () => niwa.shell.run(`echo ${opener} ${path}`) }];
    },
  },
});
