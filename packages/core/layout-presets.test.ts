import type { LayoutPreset, LayoutsConfig } from "@niwaterm/config";
import { describe, expect, test } from "./testing";
import { BUILTIN_LAYOUT_DESCRIPTIONS } from "./builtin-layouts";
import {
  type LayoutSource,
  listResolvedLayouts,
  resolveLayoutPresetByName,
  resolveTabCwd,
} from "./layout-presets";

const root = "/proj";

const PROJECT_LAYOUTS: LayoutsConfig = {
  dev: { description: "project dev", layout: { kind: "tile", tabs: [{ name: "editor" }] } },
};

/** プロジェクトローカル設定の無い場所から見たプリセット */
function globalSource(global: LayoutsConfig): LayoutSource {
  return {
    global,
    resolveProjectRoot: async () => null,
    loadProjectLayouts: async () => ({}),
  };
}

/** PROJECT_LAYOUTSを持つプロジェクトから見たプリセット */
function projectSource(global: LayoutsConfig): LayoutSource {
  return {
    global,
    resolveProjectRoot: async () => root,
    loadProjectLayouts: async () => PROJECT_LAYOUTS,
  };
}

describe("resolveLayoutPresetByName", () => {
  const GLOBAL: LayoutsConfig = {
    dev: { description: "global dev", layout: { kind: "tile", tabs: [{ name: "global" }] } },
    onlyGlobal: { layout: { kind: "tile", tabs: [{}] } },
  };

  test("同名プリセットはプロジェクト側が勝つ", async () => {
    const resolved = await resolveLayoutPresetByName("dev", root, projectSource(GLOBAL));
    expect(resolved).toMatchObject({
      kind: "config",
      projectRoot: root,
      preset: { description: "project dev" },
    });
  });

  test("プロジェクトに無ければグローバルへフォールバックし、projectRootはnullになる", async () => {
    const resolved = await resolveLayoutPresetByName("onlyGlobal", root, projectSource(GLOBAL));
    expect(resolved?.projectRoot).toBeNull();
  });

  test(".niwaterm/が無ければグローバルのみで解決する", async () => {
    const resolved = await resolveLayoutPresetByName("dev", root, globalSource(GLOBAL));
    expect(resolved).toMatchObject({
      kind: "config",
      projectRoot: null,
      preset: { description: "global dev" },
    });
  });

  test("どちらにも無ければnull", async () => {
    expect(await resolveLayoutPresetByName("missing", root, globalSource(GLOBAL))).toBeNull();
  });

  test("設定に無いビルトイン名はビルトインとして解決される", async () => {
    expect(await resolveLayoutPresetByName("empty", root, globalSource(GLOBAL))).toEqual({
      kind: "builtin",
      name: "empty",
      projectRoot: null,
    });
  });

  test("同名のユーザー定義プリセットがあればビルトインは隠れる", async () => {
    const shadowed: LayoutsConfig = { empty: { layout: { kind: "tile", tabs: [{}] } } };
    const resolved = await resolveLayoutPresetByName("empty", root, globalSource(shadowed));
    expect(resolved?.kind).toBe("config");
  });
});

describe("listResolvedLayouts", () => {
  const GLOBAL: LayoutsConfig = {
    dev: { description: "global dev", layout: { kind: "tile", tabs: [{}] } },
    zzz: { layout: { kind: "tile", tabs: [{}] } },
  };

  const BUILTIN_EMPTY = {
    name: "empty",
    description: BUILTIN_LAYOUT_DESCRIPTIONS.empty,
    projectRoot: null,
    builtin: true,
  };

  test("プロジェクト→グローバル→ビルトインの順に並び、同名はプロジェクト側だけを返す", async () => {
    expect(await listResolvedLayouts(root, projectSource(GLOBAL))).toEqual([
      { name: "dev", description: "project dev", projectRoot: root },
      { name: "zzz", projectRoot: null },
      BUILTIN_EMPTY,
    ]);
  });

  test(".niwaterm/が無ければグローバルとビルトインのみ", async () => {
    expect(await listResolvedLayouts(root, globalSource(GLOBAL))).toEqual([
      { name: "dev", description: "global dev", projectRoot: null },
      { name: "zzz", projectRoot: null },
      BUILTIN_EMPTY,
    ]);
  });

  test("ビルトインと同名のユーザー定義プリセットがあれば、ビルトイン側は出さない", async () => {
    const shadowed: LayoutsConfig = {
      empty: { description: "user empty", layout: { kind: "tile", tabs: [{}] } },
    };
    expect(await listResolvedLayouts(root, globalSource(shadowed))).toEqual([
      { name: "empty", description: "user empty", projectRoot: null },
    ]);
  });

  test("validateを渡すと、誤りのあるプリセットにだけerrorが付く", async () => {
    const validate = (preset: LayoutPreset) =>
      preset.description === "global dev" ? "broken" : null;
    expect(await listResolvedLayouts(root, globalSource(GLOBAL), validate)).toEqual([
      { name: "dev", description: "global dev", projectRoot: null, error: "broken" },
      { name: "zzz", projectRoot: null },
      BUILTIN_EMPTY,
    ]);
  });
});

describe("resolveTabCwd", () => {
  test("cwd未指定ならbaseそのもの", () => {
    expect(resolveTabCwd(undefined, "/proj")).toBe("/proj");
  });

  test("相対パスはbase基準で解決する", () => {
    expect(resolveTabCwd("packages/cli", "/proj")).toBe("/proj/packages/cli");
    expect(resolveTabCwd("./packages/cli", "/proj")).toBe("/proj/packages/cli");
  });

  test("絶対パスはそのまま", () => {
    expect(resolveTabCwd("/elsewhere", "/proj")).toBe("/elsewhere");
  });

  test("baseが無ければ素通し（newTab側の既定＝ホームに委ねる）", () => {
    expect(resolveTabCwd(undefined, undefined)).toBeUndefined();
    expect(resolveTabCwd("rel", undefined)).toBe("rel");
  });
});
