import { defineConfig } from "@niwaterm/config";
import { fontSize } from "./part";

console.log("loading", { ok: true });

export default defineConfig({
  appearance: { fontSize },
  keybindings: (niwa) => {
    niwa.keybind("g", () => niwa.tab.current()?.tabId ?? "none");
  },
  mouse: {
    selectionMenu: async (selection, niwa) => {
      const r = await niwa.shell.run(`echo ${selection.text}`);
      return [{ label: r.stdout, run: () => selection.text.length }];
    },
  },
});
