import type { ResolvedHoverButtonConfig, ResolvedHoverButtonHandle } from "@niwaterm/config";
import { expect, test } from "nsh/test";
import { groupHoverButtons } from "./hover-button-groups";

const handle = (icon: string): ResolvedHoverButtonHandle => ({
  style: "floating",
  icon,
  shape: "round",
});

const button = (
  id: string,
  position: ResolvedHoverButtonConfig["position"],
  opts: { handle?: ResolvedHoverButtonHandle; trigger?: number } = {},
): ResolvedHoverButtonConfig => ({
  id,
  position,
  css: "",
  handle: opts.handle ?? null,
  trigger: opts.trigger ?? 6,
});

const summary = (buttons: ResolvedHoverButtonConfig[]) =>
  groupHoverButtons(buttons).map((g) => ({
    key: g.key,
    buttons: g.buttons.map((b) => b.id),
    reveal: g.revealButtons?.map((b) => b.id) ?? null,
  }));

test("同じ位置の取っ手ありのボタンは設定の順で1つにまとめ、先のボタンの取っ手を代表にする", () => {
  const groups = groupHoverButtons([
    button("a", "top-right", { handle: handle("menu") }),
    button("b", "left"),
    button("c", "top-right", { handle: handle("plus") }),
  ]);
  expect(groups.map((g) => [g.key, g.buttons.map((b) => b.id)])).toEqual([
    ["top-right:handle", ["a", "c"]],
    ["left:strip", ["b"]],
  ]);
  expect(groups[0]?.handle?.icon).toBe("menu");
});

test("帯の太さはまとめたボタンのうち最も太いものにする", () => {
  const [group] = groupHoverButtons([
    button("a", "bottom", { trigger: 4 }),
    button("b", "bottom", { trigger: 12 }),
    button("c", "bottom", { trigger: 8 }),
  ]);
  expect(group?.trigger).toBe(12);
});

test("取っ手ありとなしは別々にまとめ、CLIで開いたときは取っ手のグループが全部を並べる", () => {
  expect(
    summary([
      button("strip1", "right"),
      button("h1", "right", { handle: handle("menu") }),
      button("strip2", "right"),
    ]),
  ).toEqual([
    { key: "right:strip", buttons: ["strip1", "strip2"], reveal: null },
    { key: "right:handle", buttons: ["h1"], reveal: ["strip1", "h1", "strip2"] },
  ]);
});

test("取っ手の無い位置では帯のグループがCLIで開く", () => {
  expect(summary([button("a", "top"), button("b", "top")])).toEqual([
    { key: "top:strip", buttons: ["a", "b"], reveal: ["a", "b"] },
  ]);
});
