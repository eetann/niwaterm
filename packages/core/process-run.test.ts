import { describe, expect, test } from "./testing";
import { createShellRunner, detectShellProfiles, type RunProcessOptions } from "./process-run";

describe("createShellRunner", () => {
  test("タブと同じ包み方でシェルを起動し、結果を読む", async () => {
    const seen: RunProcessOptions[] = [];
    const run = createShellRunner(async (options) => {
      seen.push(options);
      return { exitCode: 0, stdout: "out", stderr: "" };
    }, "linux");
    expect(await run("echo hi", { shell: "bash", cwd: "/tmp", env: { A: "1" } })).toEqual({
      exitCode: 0,
      stdout: "out",
      stderr: "",
    });
    expect(seen).toEqual([
      { argv: ["bash", "-l", "-i", "-c", "echo hi"], cwd: "/tmp", env: { A: "1" } },
    ]);
  });

  test("終了コードが無ければ-1、起動できなければ例外にする", async () => {
    const noCode = createShellRunner(
      async () => ({ exitCode: null, stdout: "", stderr: "" }),
      "linux",
    );
    expect((await noCode("x", {})).exitCode).toBe(-1);
    const failed = createShellRunner(async () => ({ error: "no such file" }), "linux");
    await expect(failed("x", {})).rejects.toThrow("niwa.shell.run: no such file");
    const abandoned = createShellRunner(async () => null, "linux");
    await expect(abandoned("x", {})).rejects.toThrow("abandoned");
  });
});

describe("detectShellProfiles", () => {
  test("PowerShellと、wsl.exeが挙げたディストロを返す", async () => {
    const profiles = await detectShellProfiles(
      async () => ({ exitCode: 0, stdout: "NixOS\n", stderr: "" }),
      () => {},
    );
    expect(profiles.map((p) => p.id)).toEqual(["powershell", "wsl-NixOS"]);
  });

  test("wsl.exeが無くてもPowerShellは返す", async () => {
    const logs: string[] = [];
    const profiles = await detectShellProfiles(
      async () => {
        throw new Error("not found");
      },
      (message) => logs.push(message),
    );
    expect(profiles.map((p) => p.id)).toEqual(["powershell"]);
    expect(logs).toHaveLength(1);
  });
});
