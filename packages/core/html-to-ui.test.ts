import { Kbd, Text } from "@niwaterm/config";
import { htmlToUiContent } from "./html-to-ui";
import { describe, expect, test } from "./testing";

describe("htmlToUiContent", () => {
  test("文字だけならそのまま返し、空白の並びは1つに詰める", () => {
    expect(htmlToUiContent("  main   branch \n")).toEqual(["main branch"]);
    expect(htmlToUiContent("")).toEqual([]);
  });

  test("文字を飾るタグは部品へ写す", () => {
    expect(htmlToUiContent("<b>main</b> <i>dirty</i> <code>abc</code> <small>x</small>")).toEqual([
      Text({ bold: true }, "main"),
      " ",
      Text({ italic: true }, "dirty"),
      " ",
      Text({ mono: true }, "abc"),
      " ",
      Text({ size: "xs" }, "x"),
    ]);
    expect(htmlToUiContent("<strong>a</strong><em>b</em>")).toEqual([
      Text({ bold: true }, "a"),
      Text({ italic: true }, "b"),
    ]);
  });

  test("入れ子のタグは入れ子のTextになる", () => {
    expect(htmlToUiContent("<b>a <i>b</i></b>")).toEqual([
      Text({ bold: true }, "a ", Text({ italic: true }, "b")),
    ]);
  });

  test("kbdはKbd、brは改行にする", () => {
    expect(htmlToUiContent("押す<kbd>C-b</kbd><br>次")).toEqual(["押す", Kbd("C-b"), "\n次"]);
  });

  test("写さないタグは外して中身の文字を残し、属性は読まない", () => {
    expect(
      htmlToUiContent(
        '<span class="branch" style="color:red">main</span><div><a href="x">link</a></div>',
      ),
    ).toEqual(["mainlink"]);
  });

  test("style・scriptとコメントは中身ごと捨てる", () => {
    expect(htmlToUiContent("<style>.x{}</style>a<!-- memo -->b<script>1</script>")).toEqual(["ab"]);
  });

  test("文字参照を戻す", () => {
    expect(htmlToUiContent("&lt;b&gt; &amp; &#x41;&#66; &nbsp;&unknown;")).toEqual([
      "<b> & AB  &unknown;",
    ]);
  });

  test("閉じ忘れ・開いていない閉じタグ・裸の<も崩れずに扱う", () => {
    expect(htmlToUiContent("<b>a</i>b")).toEqual([Text({ bold: true }, "ab")]);
    expect(htmlToUiContent("<b>a<i>b</b>c")).toEqual([
      Text({ bold: true }, "a", Text({ italic: true }, "b")),
      "c",
    ]);
    expect(htmlToUiContent("1 < 2")).toEqual(["1 < 2"]);
  });
});
