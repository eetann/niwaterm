import { expect, test } from "nsh/test";
import { loadPersistedState, savePersistedState, type StateFiles } from "./persistence";

function memoryFiles(
  initial: Record<string, string> = {},
): StateFiles & { files: Record<string, string> } {
  const files = { ...initial };
  return {
    files,
    read: (name) => files[name] ?? null,
    write(name, text) {
      files[name] = text;
    },
  };
}

const state = { version: 3, activeWorkspaceIndex: 0, workspaces: [] };

test("保存していなければnone", () => {
  expect(loadPersistedState(memoryFiles()).kind).toBe("none");
});

test("保存した状態を読み戻せる", () => {
  const files = memoryFiles();
  savePersistedState(state as never, files);
  const result = loadPersistedState(files);
  expect(result.kind).toBe("restored");
});

test("本体が壊れていたら控えから読む", () => {
  const files = memoryFiles({
    "workspaces.json": "{ broken",
    "workspaces.json.bak": JSON.stringify(state),
  });
  const result = loadPersistedState(files);
  expect(result.kind === "restored" && result.fromBackup).toBe(true);
});

test("どちらも読めなければunreadable", () => {
  const files = memoryFiles({ "workspaces.json": "{ broken" });
  expect(loadPersistedState(files).kind).toBe("unreadable");
});
