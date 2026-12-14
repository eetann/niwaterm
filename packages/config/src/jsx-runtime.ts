// 設定ファイルのJSXの変換先（`jsxImportSource: "@niwaterm/config"`）。
// `<Badge tone="warning">3</Badge>`は`jsx(Badge, { tone: "warning", children: "3" })`になり、
// 部品の関数を呼んだ結果（UiElement）がそのまま値になる。HTMLのタグ（`<div>`など）は書けない。

import { Fragment, type UiChild, type UiElement } from "./ui";

export { Fragment };

/** JSXの要素に書ける部品。`(props) => UiElement`なら自作の部品も書ける */
type UiJsxComponent = (props: never) => UiElement;

export function jsx(type: UiJsxComponent, props: Record<string, unknown>): UiElement {
  if (typeof type !== "function") {
    throw new Error(
      `<${String(type)}>は書けません。@niwaterm/configの部品（Text・Rowなど）か、UiElementを返す関数を使ってください`,
    );
  }
  return (type as (props: Record<string, unknown>) => UiElement)(props);
}

export const jsxs = jsx;

export declare namespace JSX {
  type Element = UiElement;
  interface ElementChildrenAttribute {
    children: UiChild;
  }
  // HTMLのタグは無い
  interface IntrinsicElements {}
}
