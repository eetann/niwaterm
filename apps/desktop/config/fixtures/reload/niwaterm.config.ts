import { defineConfig } from "@niwaterm/config";

export default defineConfig({
  keybindings: (niwa) => {
    niwa.keybind("r", async () => {
      await niwa.reloadConfig();
      niwa.notify({ title: "reloaded" });
    });
  },
});
