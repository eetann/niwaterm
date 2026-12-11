import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  backupFilePathOf,
  loadPersistedState,
  persistedFilePath,
  savePersistedState,
  savePersistedStateSync,
} from "./persistence";
import { type PersistedState } from "../core/persistence";

/**
 * 「復元できたか」だけを見るテスト用ヘルパー。復元できなかった理由（none/unreadable）の
 * 区別は専用のテストで確かめる
 */
async function restoredState(path: string): Promise<PersistedState | null> {
  const result = await loadPersistedState(path);
  return result.kind === "restored" ? result.state : null;
}

describe("loadPersistedState / savePersistedState", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "niwaterm-persistence-test-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("保存→読み込みでラウンドトリップする", async () => {
    const path = join(dir, "nested", "workspaces.json");
    const state: PersistedState = {
      version: 3,
      activeWorkspaceIndex: 1,
      workspaces: [
        {
          activeBoardIndex: 0,
          boards: [{ layout: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 } }],
        },
        {
          name: "second",
          activeBoardIndex: 0,
          boards: [
            {
              layout: {
                kind: "split",
                direction: "row",
                ratio: 0.5,
                first: {
                  kind: "leaf",
                  tabs: [
                    { kind: "terminal", shell: "wsl.exe -d NixOS", vars: { cwd: "/home/eetann" } },
                    { kind: "browser", url: "https://example.com" },
                  ],
                  activeTabIndex: 1,
                  name: "left",
                  focused: true,
                },
                second: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 },
              },
            },
          ],
        },
      ],
    };
    await savePersistedState(path, state);
    expect(await restoredState(path)).toEqual(state);
  });

  test("version 2の旧形式ファイルは単一Boardのworkspaceとしてマイグレーションされる（ADR 0006）", async () => {
    const path = join(dir, "v2-migration.json");
    await writeFile(
      path,
      JSON.stringify({
        version: 2,
        activeWorkspaceIndex: 0,
        workspaces: [
          {
            name: "legacy",
            layout: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 },
          },
          {
            layout: {
              kind: "leaf",
              tabs: [{ kind: "browser", url: "https://example.com" }],
              activeTabIndex: 0,
            },
          },
        ],
      }),
    );

    expect(await restoredState(path)).toEqual({
      version: 3,
      activeWorkspaceIndex: 0,
      workspaces: [
        {
          name: "legacy",
          activeBoardIndex: 0,
          boards: [{ layout: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 } }],
        },
        {
          activeBoardIndex: 0,
          boards: [
            {
              layout: {
                kind: "leaf",
                tabs: [{ kind: "browser", url: "https://example.com" }],
                activeTabIndex: 0,
              },
            },
          ],
        },
      ],
    });
  });

  test("ファイルが存在しない場合は復元しない", async () => {
    expect(await restoredState(join(dir, "not-found.json"))).toBeNull();
  });

  test("壊れたJSONの場合は復元しない", async () => {
    const path = join(dir, "broken.json");
    await writeFile(path, "{ this is not valid json");
    expect(await restoredState(path)).toBeNull();
  });

  test("versionが一致しない場合は復元しない（旧v1ファイルは新スキーマで拒否される）", async () => {
    const path = join(dir, "wrong-version.json");
    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        workspaces: [{ layout: { kind: "leaf", tabCount: 1, activeTabIndex: 0 } }],
        activeWorkspaceIndex: 0,
      }),
    );
    expect(await restoredState(path)).toBeNull();
  });

  test("スキーマが不正な場合は復元しない", async () => {
    const path = join(dir, "invalid-schema.json");
    await writeFile(path, JSON.stringify({ version: 2, workspaces: "not-an-array" }));
    expect(await restoredState(path)).toBeNull();
  });

  test("browserタブでurlが欠落している場合は復元しない", async () => {
    const path = join(dir, "invalid-browser-tab.json");
    await writeFile(
      path,
      JSON.stringify({
        version: 2,
        activeWorkspaceIndex: 0,
        workspaces: [{ layout: { kind: "leaf", tabs: [{ kind: "browser" }], activeTabIndex: 0 } }],
      }),
    );
    expect(await restoredState(path)).toBeNull();
  });

  test("Boardのstartup（起動時レイアウト）がラウンドトリップする", async () => {
    const path = join(dir, "board-startup.json");
    const state: PersistedState = {
      version: 3,
      activeWorkspaceIndex: 0,
      workspaces: [
        {
          activeBoardIndex: 0,
          boards: [
            {
              layout: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 },
              name: "dev",
              startup: { preset: "dev", restoreMode: "layout" },
            },
            {
              layout: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 },
              startup: { preset: "notes", restoreMode: "restore" },
            },
          ],
        },
      ],
    };
    await savePersistedState(path, state);
    expect(await restoredState(path)).toEqual(state);
  });

  test("BoardのworktreePathがラウンドトリップする", async () => {
    const path = join(dir, "board-worktree-path.json");
    const state: PersistedState = {
      version: 3,
      activeWorkspaceIndex: 0,
      workspaces: [
        {
          activeBoardIndex: 0,
          boards: [
            {
              layout: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 },
              name: "feat/x",
              worktreePath: "/repo/work/feature",
            },
            { layout: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 } },
          ],
        },
      ],
    };
    await savePersistedState(path, state);
    expect(await restoredState(path)).toEqual(state);
  });

  test("worktreePathが文字列でない場合は復元しない", async () => {
    const path = join(dir, "invalid-worktree-path.json");
    await writeFile(
      path,
      JSON.stringify({
        version: 3,
        activeWorkspaceIndex: 0,
        workspaces: [
          {
            activeBoardIndex: 0,
            boards: [
              {
                layout: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 },
                worktreePath: 1,
              },
            ],
          },
        ],
      }),
    );
    expect(await restoredState(path)).toBeNull();
  });

  test("startupのrestoreModeが未知の値の場合は復元しない", async () => {
    const path = join(dir, "invalid-startup-mode.json");
    await writeFile(
      path,
      JSON.stringify({
        version: 3,
        activeWorkspaceIndex: 0,
        workspaces: [
          {
            activeBoardIndex: 0,
            boards: [
              {
                layout: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 },
                startup: { preset: "dev", restoreMode: "preset" },
              },
            ],
          },
        ],
      }),
    );
    expect(await restoredState(path)).toBeNull();
  });

  test("startupのpresetが空文字列の場合は復元しない", async () => {
    const path = join(dir, "invalid-startup-preset.json");
    await writeFile(
      path,
      JSON.stringify({
        version: 3,
        activeWorkspaceIndex: 0,
        workspaces: [
          {
            activeBoardIndex: 0,
            boards: [
              {
                layout: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 },
                startup: { preset: "", restoreMode: "layout" },
              },
            ],
          },
        ],
      }),
    );
    expect(await restoredState(path)).toBeNull();
  });

  test("startupのprojectRoot（プリセットの解決元）がラウンドトリップする", async () => {
    const path = join(dir, "board-startup-project-root.json");
    const state = {
      version: 3 as const,
      activeWorkspaceIndex: 0,
      workspaces: [
        {
          activeBoardIndex: 0,
          boards: [
            {
              layout: {
                kind: "leaf" as const,
                tabs: [{ kind: "terminal" as const }],
                activeTabIndex: 0,
              },
              startup: {
                preset: "dev",
                restoreMode: "layout" as const,
                projectRoot: "/home/me/repo",
              },
            },
          ],
        },
      ],
    };
    await writeFile(path, JSON.stringify(state));
    expect(await restoredState(path)).toEqual(state);
  });

  test("startupのcwd（紐づけ時の実行ディレクトリ）がラウンドトリップする", async () => {
    const path = join(dir, "board-startup-cwd.json");
    const state = {
      version: 3 as const,
      activeWorkspaceIndex: 0,
      workspaces: [
        {
          activeBoardIndex: 0,
          boards: [
            {
              layout: {
                kind: "leaf" as const,
                tabs: [{ kind: "terminal" as const }],
                activeTabIndex: 0,
              },
              startup: {
                preset: "dev",
                restoreMode: "layout" as const,
                cwd: "/home/me/dotfiles",
              },
            },
          ],
        },
      ],
    };
    await writeFile(path, JSON.stringify(state));
    expect(await restoredState(path)).toEqual(state);
  });

  test("startupのtabCwd（タブを開く基準ディレクトリ）がラウンドトリップする", async () => {
    const path = join(dir, "board-startup-tab-cwd.json");
    const state = {
      version: 3 as const,
      activeWorkspaceIndex: 0,
      workspaces: [
        {
          activeBoardIndex: 0,
          boards: [
            {
              layout: {
                kind: "leaf" as const,
                tabs: [{ kind: "terminal" as const }],
                activeTabIndex: 0,
              },
              startup: {
                preset: "dev",
                restoreMode: "layout" as const,
                projectRoot: "/repo/main",
                tabCwd: "/repo/work/feature",
              },
            },
          ],
        },
      ],
    };
    await writeFile(path, JSON.stringify(state));
    expect(await restoredState(path)).toEqual(state);
  });

  test("startupのtabCwdが空文字列の場合は復元しない", async () => {
    const path = join(dir, "invalid-startup-tab-cwd.json");
    await writeFile(
      path,
      JSON.stringify({
        version: 3,
        activeWorkspaceIndex: 0,
        workspaces: [
          {
            activeBoardIndex: 0,
            boards: [
              {
                layout: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 },
                startup: { preset: "dev", restoreMode: "layout", tabCwd: "" },
              },
            ],
          },
        ],
      }),
    );
    expect(await restoredState(path)).toBeNull();
  });

  test("startupのcwdが空文字列の場合は復元しない", async () => {
    const path = join(dir, "invalid-startup-cwd.json");
    await writeFile(
      path,
      JSON.stringify({
        version: 3,
        activeWorkspaceIndex: 0,
        workspaces: [
          {
            activeBoardIndex: 0,
            boards: [
              {
                layout: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 },
                startup: { preset: "dev", restoreMode: "layout", cwd: "" },
              },
            ],
          },
        ],
      }),
    );
    expect(await restoredState(path)).toBeNull();
  });

  test("startupのprojectRootが空文字列の場合は復元しない", async () => {
    const path = join(dir, "invalid-startup-project-root.json");
    await writeFile(
      path,
      JSON.stringify({
        version: 3,
        activeWorkspaceIndex: 0,
        workspaces: [
          {
            activeBoardIndex: 0,
            boards: [
              {
                layout: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 },
                startup: { preset: "dev", restoreMode: "layout", projectRoot: "" },
              },
            ],
          },
        ],
      }),
    );
    expect(await restoredState(path)).toBeNull();
  });

  test("varsの値が文字列でない場合は復元しない", async () => {
    const path = join(dir, "invalid-vars.json");
    await writeFile(
      path,
      JSON.stringify({
        version: 2,
        activeWorkspaceIndex: 0,
        workspaces: [
          {
            layout: {
              kind: "leaf",
              tabs: [{ kind: "terminal", vars: { cwd: 123 } }],
              activeTabIndex: 0,
            },
          },
        ],
      }),
    );
    expect(await restoredState(path)).toBeNull();
  });
});

describe("persistedFilePath", () => {
  test("アプリケーションサポートディレクトリ配下のniwaterm-wip/workspaces.jsonを指す", () => {
    // Windowsは%APPDATA%配下、それ以外(macOS)はApplication Support配下。
    // テスト実行時はapp-variant.generated.tsのデフォルト値("niwaterm-wip")が使われる
    expect(persistedFilePath()).toMatch(
      process.platform === "win32"
        ? /Roaming\\niwaterm-wip\\workspaces\.json$/
        : /Library\/Application Support\/niwaterm-wip\/workspaces\.json$/,
    );
  });
});

describe("読み込み失敗の扱いとバックアップ", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "niwaterm-persistence-backup-test-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** ワークスペース名だけを変えた最小の状態。世代の違いを名前で見分ける */
  function sampleState(name: string): PersistedState {
    return {
      version: 3,
      activeWorkspaceIndex: 0,
      workspaces: [
        {
          name,
          activeBoardIndex: 0,
          boards: [{ layout: { kind: "leaf", tabs: [{ kind: "terminal" }], activeTabIndex: 0 } }],
        },
      ],
    };
  }

  test("本体もバックアップも無ければnone（初回起動）", async () => {
    expect(await loadPersistedState(join(dir, "workspaces.json"))).toEqual({ kind: "none" });
  });

  test("本体が読めずバックアップも無ければunreadable（保存を止めるための合図）", async () => {
    const path = join(dir, "workspaces.json");
    await writeFile(path, '{"version": 3, "workspa');
    const result = await loadPersistedState(path);
    expect(result.kind).toBe("unreadable");
    expect(result.kind === "unreadable" && result.reason).toContain(path);
  });

  test("本体が読めなければバックアップから復元する", async () => {
    const path = join(dir, "workspaces.json");
    await writeFile(backupFilePathOf(path), JSON.stringify(sampleState("前の世代")));
    await writeFile(path, "{ 途中で切れたJSON");

    expect(await loadPersistedState(path)).toEqual({
      kind: "restored",
      state: sampleState("前の世代"),
      fromBackup: true,
    });
  });

  test("本体が無くてもバックアップがあれば復元する", async () => {
    const path = join(dir, "workspaces.json");
    await writeFile(backupFilePathOf(path), JSON.stringify(sampleState("前の世代")));

    const result = await loadPersistedState(path);
    expect(result.kind === "restored" && result.fromBackup).toBe(true);
  });

  test("保存すると直前の内容がバックアップへ退避される", async () => {
    const path = join(dir, "nested", "workspaces.json");
    await savePersistedState(path, sampleState("1世代目"));
    await savePersistedState(path, sampleState("2世代目"));

    expect(await restoredState(path)).toEqual(sampleState("2世代目"));
    expect(await restoredState(backupFilePathOf(path))).toEqual(sampleState("1世代目"));
  });

  test("保存後に一時ファイルが残らない", async () => {
    const path = join(dir, "workspaces.json");
    await savePersistedState(path, sampleState("1世代目"));
    await savePersistedState(path, sampleState("2世代目"));
    savePersistedStateSync(path, sampleState("3世代目"));

    expect((await readdir(dir)).sort()).toEqual(["workspaces.json", "workspaces.json.bak"]);
  });

  test("savePersistedStateSyncも同じ形で書き出す", async () => {
    const path = join(dir, "nested", "workspaces.json");
    savePersistedStateSync(path, sampleState("1世代目"));
    savePersistedStateSync(path, sampleState("2世代目"));

    expect(await restoredState(path)).toEqual(sampleState("2世代目"));
    expect(await restoredState(backupFilePathOf(path))).toEqual(sampleState("1世代目"));
  });

  test("非同期・同期の書き出しは互いのバックアップを引き継ぐ", async () => {
    const path = join(dir, "workspaces.json");
    await savePersistedState(path, sampleState("1世代目"));
    savePersistedStateSync(path, sampleState("2世代目"));

    expect(await restoredState(path)).toEqual(sampleState("2世代目"));
    expect(await restoredState(backupFilePathOf(path))).toEqual(sampleState("1世代目"));
  });
});
