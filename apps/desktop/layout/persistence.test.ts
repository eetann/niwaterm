import { expect, test } from "nsh/test";
import { createStateSaver, loadPersistedState, type StateFiles } from "./persistence";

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
  createStateSaver(files)(state as never);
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

test("同じ内容は書き直さず、変わったら書く", () => {
  const files = memoryFiles();
  let writes = 0;
  const save = createStateSaver({
    read: files.read,
    write(name, text) {
      writes++;
      files.write(name, text);
    },
  });
  save(state as never);
  save({ ...state } as never);
  expect(writes).toBe(1);
  save({ ...state, activeWorkspaceIndex: 1 } as never);
  expect(writes).toBe(2);
  save(state as never);
  expect(writes).toBe(3);
});

test("書き込みに失敗した内容は次の保存でもう一度書く", () => {
  const files = memoryFiles();
  let failing = true;
  const save = createStateSaver({
    read: files.read,
    write(name, text) {
      if (failing) throw new Error("disk full");
      files.write(name, text);
    },
  });
  expect(() => save(state as never)).toThrow();
  failing = false;
  save(state as never);
  expect(loadPersistedState(files).kind).toBe("restored");
});
