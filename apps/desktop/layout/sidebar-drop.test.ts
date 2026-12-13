import { expect, test } from "nsh/test";
import { createSidebarDrop, indexAt } from "./sidebar-drop";

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ top: i * 20, height: 20 }));

test("動かすものを抜いた並びで、中心より下にある数が移動先の番号になる", () => {
  expect(indexAt(rows(3), 0, 5)).toBe(0);
  expect(indexAt(rows(3), 0, 35)).toBe(1);
  expect(indexAt(rows(3), 0, 100)).toBe(2);
  expect(indexAt(rows(3), 2, -10)).toBe(0);
  expect(indexAt([undefined, ...rows(2)], 1, 100)).toBe(1);
});

test("Boardを別のワークスペースの区画へ落とすと、その中での位置を返す", () => {
  const drop = createSidebarDrop();
  drop.setWorkspaceSpan("w1", { top: 0, height: 70 });
  drop.setWorkspaceSpan("w2", { top: 80, height: 70 });
  // 区画の見出しが30、その下にBoardの行が20ずつ
  drop.setBoardSpan("a", { top: 30, height: 20 });
  drop.setBoardSpan("b", { top: 50, height: 20 });
  drop.setBoardSpan("c", { top: 30, height: 20 });
  drop.setBoardSpan("d", { top: 50, height: 20 });
  const order = [
    { workspaceId: "w1", boardIds: ["a", "b"] },
    { workspaceId: "w2", boardIds: ["c", "d"] },
  ];
  expect(drop.boardTarget(order, "w1", "a", 25)).toEqual({ workspaceId: "w1", index: 1 });
  expect(drop.boardTarget(order, "w1", "a", 100)).toEqual({ workspaceId: "w2", index: 1 });
  expect(drop.boardTarget(order, "w1", "b", 500)).toEqual({ workspaceId: "w2", index: 2 });
  expect(drop.workspaceIndex(["w1", "w2"], "w1", 90)).toBe(1);
  expect(drop.workspaceIndex(["w1", "w2"], "w1", 10)).toBe(0);
});
