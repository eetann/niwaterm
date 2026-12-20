// niwatermを閉じるときに、サーバーを止めるか残すかを決める（設定の`server.onGuiClose`）

import type { NiwaUiDialogResult, ServerOnGuiClose, UiElement } from "@niwaterm/config";

export type GuiCloseChoice = "stop" | "keep";

/** 閉じるたびに聞くダイアログ。押したボタンのidが答え */
export const GUI_CLOSE_DIALOG: UiElement = {
  $ui: "dialog",
  props: {
    title: "niwatermを閉じます",
    description:
      "サーバーを残すと、タブのプロセスは動き続け、次に起動したときにそのまま繋ぎ直します。止めるとタブのプロセスも終わります。設定のserver.onGuiCloseで、聞かずに決められます。",
    size: "md",
    actions: [
      { id: "keep", label: "サーバーを残す" },
      { id: "stop", label: "サーバーも止める", tone: "destructive" },
      { id: "cancel" },
    ],
  },
  children: [],
};

/** 閉じ方を決める。nullは閉じるのをやめる */
export async function decideGuiClose(
  mode: ServerOnGuiClose,
  ask: () => Promise<NiwaUiDialogResult | null>,
): Promise<GuiCloseChoice | null> {
  if (mode !== "ask") return mode;
  const result = await ask();
  return result?.action === "stop" || result?.action === "keep" ? result.action : null;
}
