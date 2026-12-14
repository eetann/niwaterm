/** @jsxImportSource @niwaterm/config */
import { describe, expect, test } from "bun:test";
import {
  Badge,
  Fragment,
  Icon,
  isUiElement,
  Menu,
  Row,
  Separator,
  Text,
  type UiElement,
} from "./ui";

describe("部品の関数", () => {
  test("propsを省いて子だけを渡せる", () => {
    expect(Text("main")).toEqual({ $ui: "text", props: {}, children: ["main"] });
  });

  test("propsと子を並べて渡せる", () => {
    expect(Row({ gap: 1 }, Icon("git-branch"), Text({ tone: "warning" }, "main"))).toEqual({
      $ui: "row",
      props: { gap: 1 },
      children: [
        { $ui: "icon", props: { name: "git-branch" }, children: [] },
        { $ui: "text", props: { tone: "warning" }, children: ["main"] },
      ],
    });
  });

  test("数値は文字にし、null・undefined・真偽値・空文字は落とし、配列とFragmentは平らにする", () => {
    const el = Row(0, null, undefined, false, "", [1, [2]], Fragment({ children: ["a", "b"] }));
    expect(el.children).toEqual(["0", "1", "2", "a", "b"]);
  });

  test("Menuの項目のコールバックは関数のまま持つ", () => {
    const onSelect = () => "picked";
    const el = Menu({ items: [{ label: "開く", onSelect }, "separator"] }, "…");
    expect(el.$ui).toBe("menu");
    if (el.$ui !== "menu") return;
    const first = el.props.items[0];
    expect(typeof first === "object" && first.onSelect === onSelect).toBe(true);
    expect(el.children).toEqual(["…"]);
  });

  test("isUiElementは知らない種類やただのオブジェクトを部品と見なさない", () => {
    expect(isUiElement(Separator())).toBe(true);
    expect(isUiElement({ $ui: "div", props: {}, children: [] })).toBe(false);
    expect(isUiElement({ text: "x" })).toBe(false);
  });
});

describe("JSX", () => {
  test("部品の関数を呼んだのと同じ木になる", () => {
    const branch = "main";
    const el = (
      <Row gap={1}>
        <Icon name="git-branch" />
        <Text tone="warning" bold>
          {branch}
        </Text>
        {false}
        <Badge>{3}</Badge>
      </Row>
    );
    expect(el).toEqual(
      Row({ gap: 1 }, Icon("git-branch"), Text({ tone: "warning", bold: true }, branch), Badge(3)),
    );
  });

  test("自作の部品とFragmentを書ける", () => {
    const Branch = (props: { name: string }): UiElement => <Text mono>{props.name}</Text>;
    const el = (
      <Row>
        <>
          <Branch name="a" />
          <Branch name="b" />
        </>
      </Row>
    );
    expect(el.children).toEqual([Text({ mono: true }, "a"), Text({ mono: true }, "b")]);
  });
});
