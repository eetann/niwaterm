import { expect, test } from "nsh/test";
import type { SidebarWorkspaceItem } from "../../../packages/core/sidebar-props";
import {
  buildPaletteItems,
  type PaletteSources,
  shownPaletteIds,
  stepPaletteHighlight,
} from "./command-palette-items";
import { lucideIcon } from "./icons";

function workspace(id: string, active: boolean, boards: [string, boolean][]): SidebarWorkspaceItem {
  return {
    workspaceId: id,
    label: id,
    active,
    popup: null,
    boards: boards.map(([boardId, boardActive]) => ({
      boardId,
      label: boardId,
      active: boardActive,
      lastOpened: false,
      statusItems: [],
      agent: null,
      zoomed: false,
      bell: false,
      startup: null,
      worktreePath: null,
      worktreeMissing: false,
      phase: null,
      resume: null,
    })),
  };
}

const sources: PaletteSources = {
  shellProfiles: [{ id: "pwsh", name: "PowerShell", command: "pwsh" }],
  sidebarViews: [],
  boardPhases: [],
  workspaces: [
    workspace("ws-1", true, [
      ["board-a", true],
      ["board-b", false],
    ]),
    workspace("ws-2", false, [["board-c", true]]),
  ],
  commandTemplates: [],
  shortcutLabelFor: () => undefined,
};

test("どの項目のアイコンもlucideの表から引ける", () => {
  for (const item of buildPaletteItems(sources)) {
    expect(lucideIcon(item.icon) !== null ? item.icon : `missing:${item.icon}`).toBe(item.icon);
  }
});

test("今いるBoard・ワークスペースは切り替え先に出さない", () => {
  const ids = buildPaletteItems(sources).map((item) => item.id);
  expect(ids).not.toContain("board:board-a");
  expect(ids).toContain("board:board-b");
  expect(ids).toContain("board:board-c");
  expect(ids).not.toContain("workspace:ws-1");
  expect(ids).toContain("workspace:ws-2");
  expect(ids).toContain("shell:pwsh");
});

test("英語の名前で絞り込むと、そのコマンドが最初に当たる", () => {
  const items = buildPaletteItems(sources);
  // nshのCommandは、名前か検索語が文字を含む項目を並び順のまま残す
  const first = (query: string) =>
    items.find((item) =>
      [item.label, ...item.keywords].some((word) =>
        word.toLowerCase().includes(query.toLowerCase()),
      ),
    )?.label;
  expect(first("close window")).toBe("Close Window");
  expect(first("new workspace")).toBe("New Workspace");
  expect(first("split tile vertically")).toBe("Split Tile Vertically");
});

test("絞り込みはラベルか検索語が語を含む項目を、前後の空白と大文字小文字を無視して元の順で残す", () => {
  const items = buildPaletteItems(sources);
  const shown = shownPaletteIds(items, "  RENAME ");
  expect(shown).toEqual(["action:rename-tab", "action:rename-board", "action:rename-workspace"]);
  expect(shownPaletteIds(items, "PowerShellで")).toEqual(["shell:pwsh"]);
  expect(shownPaletteIds(items, "")).toHaveLength(items.length);
});

test("ハイライトは1つずつ動き、端では反対の端へ回る", () => {
  const shown = ["a", "b", "c"];
  expect(stepPaletteHighlight(shown, "a", 1)).toBe("b");
  expect(stepPaletteHighlight(shown, "c", 1)).toBe("a");
  expect(stepPaletteHighlight(shown, "a", -1)).toBe("c");
  expect(stepPaletteHighlight(shown, null, 1)).toBe("a");
  expect(stepPaletteHighlight(shown, null, -1)).toBe("c");
  expect(stepPaletteHighlight([], null, 1)).toBeNull();
});
