import { describe, expect, test } from "bun:test";
import { createProcesses } from "./processes";

describe("createProcesses", () => {
  test("起動を頼み、同じ番号で届いた結果で決着する", async () => {
    const started: Array<[number, unknown]> = [];
    const processes = createProcesses({
      runProcess: (id, options) => started.push([id, JSON.parse(options)]),
    });
    const first = processes.run({ argv: ["git", "status"], cwd: "/repo" });
    const second = processes.run({ argv: ["true"] });
    expect(started).toEqual([
      [1, { argv: ["git", "status"], cwd: "/repo" }],
      [2, { argv: ["true"] }],
    ]);
    processes.done(2, JSON.stringify({ exitCode: 0, stdout: "", stderr: "" }));
    processes.done(1, JSON.stringify({ error: "not found" }));
    processes.done(9, "{}");
    expect(await first).toEqual({ error: "not found" });
    expect(await second).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  });
});
