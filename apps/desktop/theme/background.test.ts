import { expect, test } from "nsh/test";
import { backgroundLayerOf } from "./background";

test("グラデーションはViewの背景、パスとurl()は画像として描く", () => {
  expect(backgroundLayerOf("none")).toBeNull();
  expect(backgroundLayerOf("  ")).toBeNull();
  expect(backgroundLayerOf("linear-gradient(red, blue)")).toEqual({
    kind: "gradient",
    css: "linear-gradient(red, blue)",
  });
  expect(backgroundLayerOf("/Users/me/bg.png")).toEqual({
    kind: "image",
    src: "file:///Users/me/bg.png",
  });
  expect(backgroundLayerOf("C:\\Users\\me\\bg.png")).toEqual({
    kind: "image",
    src: "file:///C:/Users/me/bg.png",
  });
  expect(backgroundLayerOf('url("https://example.com/a.png")')).toEqual({
    kind: "image",
    src: "https://example.com/a.png",
  });
  expect(backgroundLayerOf("url(data:image/png;base64,AAAA)")).toEqual({
    kind: "image",
    src: "data:image/png;base64,AAAA",
  });
});
