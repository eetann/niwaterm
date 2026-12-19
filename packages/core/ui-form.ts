// niwa.ui.dialog・sheetの入力部品の値。木からnameを付けた入力部品を拾って初期値を作り、
// 中身を差し替えた（update）ときは、同じnameの部品が残っていれば入力済みの値を引き継ぐ。

import type { UiContent, UiElement, UiFormValue, UiFormValues } from "@niwaterm/config";

/** 入力部品の初期値。入力部品でない・nameが無いものはnull */
export function defaultValueOf(el: UiElement): { name: string; value: UiFormValue } | null {
  const props = el.props as Record<string, unknown>;
  const name = props["name"];
  if (typeof name !== "string" || name === "") return null;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  switch (el.$ui) {
    case "input":
    case "textarea":
    case "select":
    case "radio-group":
      return { name, value: str(props["defaultValue"]) };
    case "checkbox":
    case "switch":
      return { name, value: props["defaultChecked"] === true };
    case "slider": {
      const min = typeof props["min"] === "number" ? props["min"] : 0;
      const value = props["defaultValue"];
      return { name, value: typeof value === "number" && Number.isFinite(value) ? value : min };
    }
    default:
      return null;
  }
}

function walk(content: readonly UiContent[], out: UiFormValues): void {
  for (const c of content) {
    if (typeof c === "string") continue;
    const entry = defaultValueOf(c);
    if (entry && !(entry.name in out)) out[entry.name] = entry.value;
    walk(c.children, out);
  }
}

/** 木の入力部品の初期値。同じnameが複数あれば先に出てきたものを使う */
export function collectDefaults(tree: UiElement): UiFormValues {
  const out: UiFormValues = {};
  walk([tree], out);
  return out;
}

/**
 * 差し替えた木の値。木に残ったnameは入力済みの値（型が同じとき）を引き継ぎ、
 * 新しいnameは初期値から始め、消えたnameは落とす
 */
export function mergeValues(previous: UiFormValues, tree: UiElement): UiFormValues {
  const next = collectDefaults(tree);
  for (const [name, value] of Object.entries(next)) {
    const old = previous[name];
    if (old !== undefined && typeof old === typeof value) next[name] = old;
  }
  return next;
}
