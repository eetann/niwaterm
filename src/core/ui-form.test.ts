import { Checkbox, Dialog, Field, Input, Select, Slider, Switch, Text } from "@niwaterm/config";
import { describe, expect, test } from "./testing";
import { collectDefaults, mergeValues } from "./ui-form";

describe("ui-form", () => {
  test("入れ子の入力部品から初期値を拾い、nameの無いものは飛ばす", () => {
    const tree = Dialog(
      Field({ label: "名前" }, Input({ name: "name", defaultValue: "a" })),
      Select({ name: "kind", options: [] }),
      Checkbox({ name: "wt", defaultChecked: true }),
      Switch({ name: "sw" }),
      Slider({ name: "n", min: 3 }),
      Input({ name: "" }),
      Text("x"),
    );
    expect(collectDefaults(tree)).toEqual({ name: "a", kind: "", wt: true, sw: false, n: 3 });
  });

  test("差し替えでは残ったnameの値を引き継ぎ、型が変われば初期値に戻す", () => {
    const before = { name: "typed", wt: false, gone: "x", n: "str" };
    const tree = Dialog(
      Input({ name: "name", defaultValue: "a" }),
      Checkbox({ name: "wt", defaultChecked: true }),
      Slider({ name: "n", defaultValue: 5 }),
      Input({ name: "fresh", defaultValue: "f" }),
    );
    expect(mergeValues(before, tree)).toEqual({ name: "typed", wt: false, n: 5, fresh: "f" });
  });
});
