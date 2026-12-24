import { describe, expect, test } from "bun:test";
import { formatRemoteStatus } from "./remote-control";

const closed = {
  open: false,
  port: null,
  defaultPort: 47321,
  listening: [],
  opening: false,
  lastError: null,
};

describe("formatRemoteStatus", () => {
  test("閉じているときは、次に開く番号（一度も開いていなければ既定の番号）を出す", () => {
    expect(formatRemoteStatus(closed)).toEqual(["closed (default port 47321)"]);
    expect(formatRemoteStatus({ ...closed, port: 50000 })).toEqual([
      "closed (opens again on port 50000)",
    ]);
  });

  test("開いているときは待ち受けているアドレスを並べる", () => {
    expect(
      formatRemoteStatus({
        ...closed,
        open: true,
        port: 47321,
        listening: ["100.64.0.1:47321", "[fd7a:115c:a1e0::1]:47321"],
      }),
    ).toEqual([
      "open on port 47321",
      "listening: 100.64.0.1:47321",
      "listening: [fd7a:115c:a1e0::1]:47321",
    ]);
  });

  test("開けずに試し続けているときは理由を出す", () => {
    expect(
      formatRemoteStatus({
        ...closed,
        open: true,
        port: 47321,
        lastError: "Tailscale is not connected (state: Stopped)",
      }),
    ).toEqual([
      "open on port 47321, but not listening yet",
      "last error: Tailscale is not connected (state: Stopped) (retrying)",
    ]);
  });
});
