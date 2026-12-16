import { defineConfig } from "@niwaterm/config";

export default defineConfig({
  mouse: {
    selectionMenu: (selection, niwa) => [
      {
        label: "open",
        run: () => niwa.tab.create({ tileId: selection.tileId, url: selection.text }),
      },
    ],
  },
});
