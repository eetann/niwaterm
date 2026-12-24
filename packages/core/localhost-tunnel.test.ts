import { createTunnelUrlMapper } from "./localhost-tunnel";
import { describe, expect, test } from "./testing";

describe("createTunnelUrlMapper", () => {
  function setup() {
    const opened: number[] = [];
    const mapper = createTunnelUrlMapper((port) => {
      opened.push(port);
      return port === 9999 ? null : 50000 + opened.length;
    });
    return { mapper, opened };
  }

  test("localhostのポートを手元の中継へ差し替え、移った先は元へ戻す", () => {
    const { mapper, opened } = setup();
    expect(mapper.toLocal("http://localhost:5173/app?x=1")).toBe("http://localhost:50001/app?x=1");
    expect(mapper.fromLocal("http://localhost:50001/other#h")).toBe(
      "http://localhost:5173/other#h",
    );
    // 同じポートは開き直さない
    expect(mapper.toLocal("http://127.0.0.1:5173")).toBe("http://127.0.0.1:50001");
    expect(opened).toEqual([5173]);
  });

  test("ポートを書いていないURL・0.0.0.0も扱う", () => {
    const { mapper } = setup();
    expect(mapper.toLocal("http://localhost/")).toBe("http://localhost:50001/");
    expect(mapper.fromLocal("http://localhost:50001/a")).toBe("http://localhost/a");
    expect(mapper.toLocal("http://0.0.0.0:3000")).toBe("http://localhost:50002");
  });

  test("localhost以外・中継を開けないポート・知らない手元のポートはそのまま", () => {
    const { mapper } = setup();
    expect(mapper.toLocal("https://example.com:5173/")).toBe("https://example.com:5173/");
    expect(mapper.toLocal("http://localhost:9999/")).toBe("http://localhost:9999/");
    expect(mapper.fromLocal("http://localhost:4000/")).toBe("http://localhost:4000/");
  });
});
