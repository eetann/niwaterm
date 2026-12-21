import { describe, expect, test } from "bun:test";
import type { RemoteStatus } from "../../../packages/protocol/src/remote";
import { createRemoteControl } from "./remote";

const status: RemoteStatus = {
  open: true,
  port: 47322,
  defaultPort: 47322,
  listening: ["100.64.0.1:47322"],
  opening: false,
  lastError: null,
};

describe("createRemoteControl", () => {
  test("頼みを番号付きで渡し、同じ番号の答えで決着する", async () => {
    const sent: Array<[number, unknown]> = [];
    const remote = createRemoteControl({
      remote: (id, request) => sent.push([id, JSON.parse(request)]),
    });
    const opened = remote.request({ op: "open", port: 47322 });
    const shown = remote.request({ op: "show" });
    expect(sent).toEqual([
      [1, { op: "open", port: 47322 }],
      [2, { op: "show" }],
    ]);
    remote.done(2, JSON.stringify({ error: null, status }));
    remote.done(1, JSON.stringify({ error: "Tailscale is not connected", status }));
    remote.done(9, "{}");
    expect(await shown).toEqual(status);
    await expect(opened).rejects.toThrow("Tailscale is not connected");
  });
});
