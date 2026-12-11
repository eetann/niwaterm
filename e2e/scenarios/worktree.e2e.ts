// `niwa worktree`でワークツリーを作り、Boardとして開き、削除する流れと、設定のフック。
// フックはCLIのプロセスで動くので、結果は使い捨てディレクトリのファイルで受け取る

import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { js, launchApp, type TestApp } from "../harness/app";
import { hasGit, initRepo } from "../harness/git";
import { pickId } from "../harness/niwa";
import { cwdCommand, pickBracketed } from "../harness/shell";

const BRANCH = "feat/e2e";

let app: TestApp;
let root: string;
let repoDir: string;
let worktreeDir: string;

beforeAll(async () => {
  app = await launchApp({
    config: (dir) => {
      root = dir;
      repoDir = join(dir, "repo");
      worktreeDir = join(dir, "worktrees", "feat-e2e");
      mkdirSync(repoDir);
      const hookFile = (name: string) => JSON.stringify(join(dir, name));
      return {
        worktree: {
          dir: join(dir, "worktrees", "${branch}"),
          fetch: false,
          onCreate: js(`async (ctx) => {
            await Bun.write(${hookFile("on-create.json")}, JSON.stringify(ctx));
          }`),
          onOpen: js(`async (ctx) => {
            await Bun.write(${hookFile("on-open.json")}, JSON.stringify(ctx));
          }`),
          onRemove: js(`async (ctx) => {
            await Bun.write(${hookFile("on-remove.json")}, JSON.stringify(ctx));
          }`),
        },
      };
    },
  });
  if (hasGit) await initRepo(repoDir, "main");
});

afterAll(async () => {
  await app?.stop();
});

async function boards() {
  return (await app.niwa.list()).workspaces.flatMap((w) => w.boards);
}

function samePath(actual: string, expected: string): boolean {
  const normalize = (path: string) => {
    const real = realpathSync.native(path);
    return process.platform === "win32" ? real.toLowerCase() : real;
  };
  return normalize(actual) === normalize(expected);
}

function readHook(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(root, name), "utf8"));
}

test.skipIf(!hasGit)(
  "worktree newでワークツリーを作り、切り替えずにブランチ名のBoardで開く",
  async () => {
    const activeBefore = (await boards()).find((b) => b.active)!.id;
    await app.niwa.ok(["worktree", "new", BRANCH, "--cwd", repoDir]);
    expect(existsSync(worktreeDir)).toBe(true);

    const board = (await boards()).find((b) => b.name === BRANCH);
    expect(board).toBeDefined();
    expect(samePath(board!.worktreePath!, worktreeDir)).toBe(true);
    expect((await boards()).find((b) => b.active)!.id).toBe(activeBefore);

    // Boardのタブはワークツリーで開く
    const tabId = board!.tabs[0]!.id;
    await app.niwa.sendLine(tabId, cwdCommand("CWD"));
    const text = await app.niwa.waitForCapture(tabId, (t) => Boolean(pickBracketed(t, "CWD")));
    expect(samePath(pickBracketed(text, "CWD")!, worktreeDir)).toBe(true);

    const created = readHook("on-create.json");
    expect(created["branch"]).toBe(BRANCH);
    expect(samePath(created["worktreePath"] as string, worktreeDir)).toBe(true);
    const opened = readHook("on-open.json");
    expect(opened["boardId"]).toBe(board!.id);
    expect(opened["created"]).toBe(true);
  },
);

test.skipIf(!hasGit)("同じブランチでもう一度worktree newしても、Boardは増えない", async () => {
  const before = (await boards()).length;
  await app.niwa.ok(["worktree", "new", BRANCH, "--cwd", repoDir]);
  expect(await boards()).toHaveLength(before);
});

test.skipIf(!hasGit)(
  "worktree listはメインのワークツリーを先頭に、作ったワークツリーを並べる",
  async () => {
    const lines = (await app.niwa.ok(["worktree", "list", "--cwd", repoDir])).trim().split("\n");
    expect(lines).toHaveLength(2);
    const [main, created] = lines.map((line) => line.split("\t"));
    expect(samePath(main![0]!.trim(), repoDir)).toBe(true);
    expect(samePath(created![0]!.trim(), worktreeDir)).toBe(true);
    expect(created![1]).toBe(BRANCH);
  },
);

test.skipIf(!hasGit)("worktree openは開いているBoardへ切り替え、新しく作らない", async () => {
  const before = (await boards()).length;
  await app.niwa.ok(["worktree", "open", BRANCH, "--cwd", repoDir]);
  const after = await boards();
  expect(after).toHaveLength(before);
  expect(after.find((b) => b.active)?.name).toBe(BRANCH);
});

test.skipIf(!hasGit)("worktree removeでワークツリーを消し、そのBoardを閉じる", async () => {
  const boardId = (await boards()).find((b) => b.name === BRANCH)!.id;
  // 削除対象のBoardの外へ切り替えておく（実行中のBoardかどうかはCLIの環境変数で決まるので必須ではない）
  pickId(await app.niwa.ok(["board", "new", "--name", "elsewhere"]), "board");
  await app.niwa.ok(["worktree", "remove", BRANCH, "--cwd", repoDir]);
  expect(existsSync(worktreeDir)).toBe(false);
  expect((await boards()).map((b) => b.id)).not.toContain(boardId);
  expect(readHook("on-remove.json")["branch"]).toBe(BRANCH);
});
