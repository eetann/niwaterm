import { describe, expect, test } from "./testing";
import { collectBrowserTabIds, nextLayerRect } from "./browser-webview-layer";

describe("collectBrowserTabIds", () => {
  test("全ワークスペース・全Boardからブラウザタブだけを集める", () => {
    const ids = collectBrowserTabIds([
      {
        boards: [
          {
            tabKinds: {
              t1: { kind: "terminal", exited: false },
              b1: { kind: "browser", url: "https://example.org/" },
            },
          },
          { tabKinds: { b2: { kind: "browser", url: "https://example.com/" } } },
        ],
      },
      { boards: [{ tabKinds: { b3: { kind: "browser", url: "about:blank" } } }] },
    ] as unknown as Parameters<typeof collectBrowserTabIds>[0]);
    expect([...ids].sort()).toEqual(["b1", "b2", "b3"]);
  });
});

describe("nextLayerRect", () => {
  const slot = { x: 10, y: 20, width: 300, height: 200 };

  test("初回はslotの矩形を返す", () => {
    expect(nextLayerRect(slot, null)).toEqual({ left: 10, top: 20, width: 300, height: 200 });
  });

  test("変わっていなければnull", () => {
    expect(nextLayerRect(slot, { left: 10, top: 20, width: 300, height: 200 })).toBeNull();
  });

  test("位置だけ動いても返す", () => {
    expect(
      nextLayerRect({ ...slot, x: 50 }, { left: 10, top: 20, width: 300, height: 200 }),
    ).toEqual({ left: 50, top: 20, width: 300, height: 200 });
  });

  test("大きさ0（非表示）なら据え置く", () => {
    expect(
      nextLayerRect(
        { x: 0, y: 0, width: 0, height: 0 },
        { left: 10, top: 20, width: 300, height: 200 },
      ),
    ).toBeNull();
  });
});
