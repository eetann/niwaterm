import { defaultAppearance, defineConfig } from "@niwaterm/config";

export default defineConfig({
  keybindings: (niwa) => {
    niwa.keybind("d", "split-horizontal");
    niwa.keybind("shift+d", "split-vertical");

    niwa.keybind("g", () => {
      niwa.popup.open({ width: 90, height: 90, command: "lazygit" });
    });
  },
  appearance: {
    ...defaultAppearance,
    fontSize: 15,
  },
  board: {
    phases: [
      { id: "plan", label: "プラン作成", color: "#6fa8dc" },
      { id: "implement", label: "実装", color: "#7fc7a6" },
      { id: "review", label: "レビュー", color: "#b98cc4" },
    ],
  },
});
