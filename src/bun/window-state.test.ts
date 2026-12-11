import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadWindowState, saveWindowState } from "./window-state";

describe("loadWindowState / saveWindowState", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "niwaterm-window-state-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("保存したフレームを読み戻せる", () => {
    const path = join(dir, "nested", "window.json");
    saveWindowState(path, { x: 10.4, y: 20.6, width: 800.2, height: 600.8 });
    expect(loadWindowState(path)).toEqual({ x: 10, y: 21, width: 800, height: 601 });
  });

  test("ファイルが無ければnull", () => {
    expect(loadWindowState(join(dir, "window.json"))).toBeNull();
  });

  test("壊れたJSONはnull", async () => {
    const path = join(dir, "window.json");
    await writeFile(path, "{ broken");
    expect(loadWindowState(path)).toBeNull();
  });

  test("versionが違えばnull", async () => {
    const path = join(dir, "window.json");
    await writeFile(path, JSON.stringify({ version: 2, x: 0, y: 0, width: 800, height: 600 }));
    expect(loadWindowState(path)).toBeNull();
  });

  test("値が欠けていればnull", async () => {
    const path = join(dir, "window.json");
    await writeFile(path, JSON.stringify({ version: 1, x: 0, y: 0, width: 800 }));
    expect(loadWindowState(path)).toBeNull();
  });
});
