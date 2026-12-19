import { describe, expect, test } from "./testing";
import type { NativeConfigVm } from "./config-vm";
import {
  loadProjectLayouts,
  type ProjectConfigHost,
  projectConfigFilePath,
  resolveProjectRoot,
} from "./project-config";

interface FakeDisk {
  dirs?: string[];
  files?: Record<string, unknown>;
  /** `git rev-parse --git-common-dir`の出力。nullならgitが失敗する */
  gitCommonDir?: string | null;
}

function fakeHost(disk: FakeDisk): ProjectConfigHost & { logs: string[] } {
  const logs: string[] = [];
  return {
    logs,
    platform: "linux",
    dirExists: (path) => disk.dirs?.includes(path) ?? false,
    fileExists: (path) => disk.files !== undefined && path in disk.files,
    packageEntry: "/pkg/index.ts",
    openConfigVm: (entry) => () => {
      const vm: NativeConfigVm = {
        load: () => ({ config: disk.files?.[entry], files: [entry] }),
        commit() {},
        discard() {},
        call: () => ({ error: "no functions" }),
        settle: () => [],
        release() {},
        dispose() {},
      };
      return vm;
    },
    runShell: async () =>
      disk.gitCommonDir === null || disk.gitCommonDir === undefined
        ? { exitCode: 128, stdout: "", stderr: "not a git repository" }
        : { exitCode: 0, stdout: `${disk.gitCommonDir}\n`, stderr: "" },
    log: (_level, message) => logs.push(message),
  };
}

describe("resolveProjectRoot", () => {
  test("cwdから上向きに.niwaterm/を探す", async () => {
    const host = fakeHost({ dirs: ["/repo/.niwaterm"] });
    expect(await resolveProjectRoot(host, "/repo/src/deep")).toBe("/repo");
  });

  test("見つからなければgitのメインワークツリーを見る", async () => {
    const host = fakeHost({ dirs: ["/main/.niwaterm"], gitCommonDir: "/main/.git" });
    expect(await resolveProjectRoot(host, "/worktrees/feature")).toBe("/main");
  });

  test("cwdが無ければnull", async () => {
    expect(await resolveProjectRoot(fakeHost({}), undefined)).toBeNull();
  });
});

describe("loadProjectLayouts", () => {
  test("プロジェクトの設定のlayoutsを読む", () => {
    const path = projectConfigFilePath("linux", "/repo");
    expect(path).toBe("/repo/.niwaterm/config.ts");
    const host = fakeHost({
      files: { [path]: { layouts: { dev: { layout: { tabs: [{ command: "vim" }] } } } } },
    });
    expect(Object.keys(loadProjectLayouts(host, "/repo"))).toEqual(["dev"]);
  });

  test("Windowsでは区切りを\\にする", () => {
    expect(projectConfigFilePath("win32", "C:\\repo")).toBe("C:\\repo\\.niwaterm\\config.ts");
  });

  test("設定ファイルが無ければ空", () => {
    expect(loadProjectLayouts(fakeHost({}), "/repo")).toEqual({});
  });

  test("形の合わないexportは読まずにログへ出す", () => {
    const path = projectConfigFilePath("linux", "/repo");
    const host = fakeHost({ files: { [path]: 42 } });
    expect(loadProjectLayouts(host, "/repo")).toEqual({});
    expect(host.logs.some((line) => line.includes("NiwatermProjectConfig"))).toBe(true);
  });
});
