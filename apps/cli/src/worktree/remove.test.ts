import { afterEach, describe, expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { chmod, exists, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import {
  countUncommittedChanges,
  countUnpushedCommits,
  deleteBranch,
  findIntegratedRemoteBranch,
  hasRemotes,
  listWorktrees,
  removeWorktree,
  removeWorktreeLeftovers,
  type WorktreeEntry,
} from "./git";
import {
  inspectWorktree,
  isInsideWorktree,
  NO_REMOTE,
  removalBlockers,
  resolveRemovalTargets,
  runRemoveHooks,
  UNKNOWN,
} from "./remove";

const NO_GIT_CONFIG = join(tmpdir(), "niwaterm-worktree-remove-test-absent-gitconfig");

/** テスト用のgitコマンド実行。失敗したら例外にする */
async function git(cwd: string, ...args: string[]): Promise<void> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
    env: { ...process.env, GIT_CONFIG_GLOBAL: NO_GIT_CONFIG, GIT_CONFIG_SYSTEM: NO_GIT_CONFIG },
  });
  const stderr = await new Response(proc.stderr).text();
  if ((await proc.exited) !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
}

/** commit 1つとfeatureワークツリーを持つリポジトリを用意する */
async function withRepo(
  fn: (ctx: { dir: string; repo: string; worktree: string }) => Promise<void>,
): Promise<void> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "niwaterm-worktree-remove-test-")));
  try {
    const repo = join(dir, "repo");
    const worktree = join(dir, "repo@feature");
    await git(dir, "init", "-b", "main", "repo");
    await git(repo, "config", "user.email", "test@example.com");
    await git(repo, "config", "user.name", "test");
    await git(repo, "commit", "--allow-empty", "-m", "init");
    await git(repo, "worktree", "add", "-b", "feature", worktree);
    await fn({ dir, repo, worktree });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** 一覧から指定パスのエントリを引く。見つからなければ例外 */
async function entryAt(repo: string, path: string): Promise<WorktreeEntry> {
  const list = await listWorktrees(repo);
  if (!list.ok) throw new Error(list.error);
  const entry = list.worktrees.find((candidate) => candidate.path === path);
  if (!entry) throw new Error(`worktree not found: ${path}`);
  return entry;
}

const CLEAN: Parameters<typeof removalBlockers>[0] = {
  uncommitted: 0,
  unpushed: 0,
  integratedInto: null,
  locked: false,
  lockedReason: null,
  prunable: false,
};

describe("removalBlockers", () => {
  test("何も無ければ削除してよい", () => {
    expect(removalBlockers(CLEAN)).toEqual([]);
    expect(removalBlockers({ ...CLEAN, unpushed: NO_REMOTE })).toEqual([]);
  });

  test("未コミットの変更・未pushのコミット・ロックをそれぞれ理由に挙げる", () => {
    const blockers = removalBlockers({
      ...CLEAN,
      uncommitted: 3,
      unpushed: 2,
      locked: true,
      lockedReason: "wip",
    });
    expect(blockers).toHaveLength(3);
    expect(blockers[0]).toContain("3件");
    expect(blockers[1]).toContain("2件");
    expect(blockers[2]).toContain("wip");
  });

  test("未pushのコミットがあっても、リモートのデフォルトブランチへ取り込み済みなら止めない", () => {
    expect(
      removalBlockers({ ...CLEAN, unpushed: 2, integratedInto: "refs/remotes/origin/main" }),
    ).toEqual([]);
  });

  test("理由の無いロックも止める", () => {
    expect(removalBlockers({ ...CLEAN, locked: true })).toEqual([
      "ワークツリーがロックされています",
    ]);
  });

  test("判定できなかった観点は安全側に倒して止める", () => {
    expect(removalBlockers({ ...CLEAN, uncommitted: UNKNOWN })).toHaveLength(1);
    expect(removalBlockers({ ...CLEAN, unpushed: UNKNOWN })).toHaveLength(1);
  });

  test("実体ディレクトリが無いワークツリーは未コミットの変更を問わない", () => {
    expect(removalBlockers({ ...CLEAN, uncommitted: UNKNOWN, prunable: true })).toEqual([]);
  });
});

describe("isInsideWorktree", () => {
  test("ワークツリー自身とその配下だけを中と見なす", () => {
    const base = join(sep, "repo", "wt");
    expect(isInsideWorktree(base, base)).toBe(true);
    expect(isInsideWorktree(base, join(base, "src"))).toBe(true);
    expect(isInsideWorktree(base, join(sep, "repo"))).toBe(false);
  });

  test("名前が前方一致するだけの兄弟ディレクトリは中ではない", () => {
    expect(isInsideWorktree(join(sep, "repo", "wt"), join(sep, "repo", "wt2"))).toBe(false);
  });
});

/** テスト用のWorktreeEntry。指定した項目以外は「何も無い普通のワークツリー」で埋める */
function makeEntry(overrides: Partial<WorktreeEntry> & { path: string }): WorktreeEntry {
  return {
    branch: null,
    head: null,
    detached: false,
    bare: false,
    locked: false,
    lockedReason: null,
    prunable: false,
    prunableReason: null,
    main: false,
    ...overrides,
  };
}

describe("resolveRemovalTargets", () => {
  const root = join(sep, "repo");
  const main = makeEntry({ path: root, branch: "main", main: true });
  const featA = makeEntry({ path: join(sep, "repo@a"), branch: "feat/a" });
  const featB = makeEntry({ path: join(sep, "repo@b"), branch: "feat/b" });
  const worktrees = [main, featA, featB];

  test("複数の指定をそれぞれのワークツリーへ解決する", () => {
    const result = resolveRemovalTargets(worktrees, ["feat/a", featB.path], root);
    expect(result).toEqual({ ok: true, targets: [featA, featB] });
  });

  test("同じワークツリーを指す重複指定は1つに畳む", () => {
    const result = resolveRemovalTargets(worktrees, ["feat/a", featA.path], root);
    expect(result).toEqual({ ok: true, targets: [featA] });
  });

  test("解決できない指定が混ざっていたら理由を全部並べ、対象は返さない", () => {
    const result = resolveRemovalTargets(worktrees, ["feat/a", "missing", "main"], root);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("解決できてはいけない");
    expect(result.errors).toHaveLength(2);
    expect(result.errors[0]).toContain("missing");
    expect(result.errors[1]).toContain("メインワークツリー");
  });

  test("ディレクトリ名が複数に一致する指定は候補を並べて止める", () => {
    const dupA = makeEntry({ path: join(sep, "one", "wt"), branch: "feat/one" });
    const dupB = makeEntry({ path: join(sep, "two", "wt"), branch: "feat/two" });
    const result = resolveRemovalTargets([main, dupA, dupB], ["wt"], root);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("解決できてはいけない");
    expect(result.errors[0]).toContain(dupA.path);
    expect(result.errors[0]).toContain(dupB.path);
  });
});

describe("countUncommittedChanges", () => {
  test("追跡ファイルの変更と未追跡ファイルの両方を数える", async () => {
    await withRepo(async ({ worktree }) => {
      expect(await countUncommittedChanges(worktree)).toBe(0);
      await writeFile(join(worktree, "tracked.txt"), "a");
      await git(worktree, "add", "tracked.txt");
      await git(worktree, "commit", "-m", "add tracked");
      await writeFile(join(worktree, "tracked.txt"), "b");
      await writeFile(join(worktree, "untracked.txt"), "c");
      expect(await countUncommittedChanges(worktree)).toBe(2);
    });
  });

  test("ディレクトリが無ければnull", async () => {
    expect(await countUncommittedChanges(join(tmpdir(), "niwaterm-worktree-does-not-exist"))).toBe(
      null,
    );
  });
});

describe("countUnpushedCommits", () => {
  test("リモート追跡ブランチに無いコミットだけを数える", async () => {
    await withRepo(async ({ repo, worktree }) => {
      // pushの代わりにリモート追跡refを直に作る（テストでネットワーク・bareリポジトリを使わないため）
      await git(repo, "remote", "add", "origin", "/dev/null");
      await git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
      const head = (await entryAt(repo, worktree)).head ?? "";
      expect(await countUnpushedCommits(repo, head)).toBe(0);

      await git(worktree, "commit", "--allow-empty", "-m", "local only");
      const next = (await entryAt(repo, worktree)).head ?? "";
      expect(await countUnpushedCommits(repo, next)).toBe(1);
    });
  });
});

/** featureへコミットを2つ積み、ファイルnotes.txtへ1行ずつ書き足す */
async function commitOnFeature(worktree: string): Promise<void> {
  await writeFile(join(worktree, "notes.txt"), "a\n");
  await git(worktree, "add", "notes.txt");
  await git(worktree, "commit", "-m", "feature 1");
  await writeFile(join(worktree, "notes.txt"), "a\nb\n");
  await git(worktree, "commit", "-am", "feature 2");
}

/**
 * featureをmainへsquashマージし、マージ後にリモートのブランチが消されて
 * `fetch --prune`された状態（origin/mainだけがあり、origin/featureが無い）を作る
 */
async function squashMergeAndPrune(repo: string, opts: { remoteHead: boolean }): Promise<void> {
  await git(repo, "merge", "--squash", "feature");
  await git(repo, "commit", "-m", "feature (#1)");
  await git(repo, "remote", "add", "origin", "/dev/null");
  await git(repo, "update-ref", "refs/remotes/origin/main", "main");
  if (opts.remoteHead) {
    await git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  }
}

describe("findIntegratedRemoteBranch", () => {
  test("squashマージ済みでリモートのブランチが消えていれば、取り込み先を返す", async () => {
    await withRepo(async ({ repo, worktree }) => {
      await commitOnFeature(worktree);
      await squashMergeAndPrune(repo, { remoteHead: true });
      const head = (await entryAt(repo, worktree)).head ?? "";
      expect(await countUnpushedCommits(repo, head)).toBe(2);
      expect(await findIntegratedRemoteBranch(repo, head)).toBe("refs/remotes/origin/main");
    });
  });

  test("squashの後でデフォルトブランチが同じ行を書き換えていても取り込み済みと判定する", async () => {
    await withRepo(async ({ repo, worktree }) => {
      await commitOnFeature(worktree);
      await git(repo, "merge", "--squash", "feature");
      await git(repo, "commit", "-m", "feature (#1)");
      await writeFile(join(repo, "notes.txt"), "a\nB\n");
      await git(repo, "commit", "-am", "rewrite b");
      await git(repo, "remote", "add", "origin", "/dev/null");
      await git(repo, "update-ref", "refs/remotes/origin/main", "main");
      const head = (await entryAt(repo, worktree)).head ?? "";
      expect(await findIntegratedRemoteBranch(repo, head)).toBe("refs/remotes/origin/main");
    });
  });

  test("rebaseマージ済み（コミットが別のハッシュで1つずつ入った）なら取り込み先を返す", async () => {
    await withRepo(async ({ repo, worktree }) => {
      await commitOnFeature(worktree);
      // mainを先に進めておく。分岐点のままcherry-pickすると同じ秒・同じ親で同じハッシュになるため
      await git(repo, "commit", "--allow-empty", "-m", "other work");
      await git(repo, "cherry-pick", "main..feature");
      await git(repo, "remote", "add", "origin", "/dev/null");
      await git(repo, "update-ref", "refs/remotes/origin/main", "main");
      const head = (await entryAt(repo, worktree)).head ?? "";
      expect(await countUnpushedCommits(repo, head)).toBe(2);
      expect(await findIntegratedRemoteBranch(repo, head)).toBe("refs/remotes/origin/main");
    });
  });

  test("リモートのHEADが無ければmainを見る", async () => {
    await withRepo(async ({ repo, worktree }) => {
      await commitOnFeature(worktree);
      await squashMergeAndPrune(repo, { remoteHead: false });
      const head = (await entryAt(repo, worktree)).head ?? "";
      expect(await findIntegratedRemoteBranch(repo, head)).toBe("refs/remotes/origin/main");
    });
  });

  test("squashマージ後にさらにコミットを積んでいれば取り込み済みとしない", async () => {
    await withRepo(async ({ repo, worktree }) => {
      await commitOnFeature(worktree);
      await squashMergeAndPrune(repo, { remoteHead: true });
      await writeFile(join(worktree, "notes.txt"), "a\nb\nc\n");
      await git(worktree, "commit", "-am", "after merge");
      const head = (await entryAt(repo, worktree)).head ?? "";
      expect(await findIntegratedRemoteBranch(repo, head)).toBe(null);
    });
  });

  test("マージしていないブランチは取り込み済みとしない", async () => {
    await withRepo(async ({ repo, worktree }) => {
      await commitOnFeature(worktree);
      await git(repo, "remote", "add", "origin", "/dev/null");
      await git(repo, "update-ref", "refs/remotes/origin/main", "main");
      const head = (await entryAt(repo, worktree)).head ?? "";
      expect(await findIntegratedRemoteBranch(repo, head)).toBe(null);
    });
  });
});

describe("inspectWorktree", () => {
  test("squashマージ済みのワークツリーは未pushのコミットがあっても止めない", async () => {
    await withRepo(async ({ repo, worktree }) => {
      await commitOnFeature(worktree);
      await squashMergeAndPrune(repo, { remoteHead: true });
      const state = await inspectWorktree(repo, await entryAt(repo, worktree));
      expect(state.unpushed).toBe(2);
      expect(state.integratedInto).toBe("refs/remotes/origin/main");
      expect(removalBlockers(state)).toEqual([]);
    });
  });

  test("リモートが無いリポジトリでは未pushを判定しない", async () => {
    await withRepo(async ({ repo, worktree }) => {
      expect(await hasRemotes(repo)).toBe(false);
      const state = await inspectWorktree(repo, await entryAt(repo, worktree));
      expect(state.unpushed).toBe(NO_REMOTE);
      expect(removalBlockers(state)).toEqual([]);
    });
  });

  test("未コミットの変更があれば削除を止める", async () => {
    await withRepo(async ({ repo, worktree }) => {
      await writeFile(join(worktree, "untracked.txt"), "a");
      const state = await inspectWorktree(repo, await entryAt(repo, worktree));
      expect(state.uncommitted).toBe(1);
      expect(removalBlockers(state)).toHaveLength(1);
    });
  });

  test("ロックされたワークツリーは理由付きで止める", async () => {
    await withRepo(async ({ repo, worktree }) => {
      await git(repo, "worktree", "lock", "--reason", "wip", worktree);
      const state = await inspectWorktree(repo, await entryAt(repo, worktree));
      expect(removalBlockers(state)).toEqual(["ワークツリーがロックされています: wip"]);
    });
  });
});

describe("removeWorktree", () => {
  test("ワークツリーを消すとgitの一覧からも消える", async () => {
    await withRepo(async ({ repo, worktree }) => {
      expect(await removeWorktree({ repoRoot: repo, path: worktree, force: false })).toEqual({
        ok: true,
      });
      const list = await listWorktrees(repo);
      expect(list.ok).toBe(true);
      if (!list.ok) return;
      expect(list.worktrees).toHaveLength(1);
    });
  });

  test("未コミットの変更があるとforce無しでは失敗する", async () => {
    await withRepo(async ({ repo, worktree }) => {
      await writeFile(join(worktree, "untracked.txt"), "a");
      const failed = await removeWorktree({ repoRoot: repo, path: worktree, force: false });
      expect(failed.ok).toBe(false);
      expect(await removeWorktree({ repoRoot: repo, path: worktree, force: true })).toEqual({
        ok: true,
      });
    });
  });

  test("ロックされていてもforceなら消える", async () => {
    await withRepo(async ({ repo, worktree }) => {
      await git(repo, "worktree", "lock", "--reason", "wip", worktree);
      expect(await removeWorktree({ repoRoot: repo, path: worktree, force: true })).toEqual({
        ok: true,
      });
    });
  });

  test("メインワークツリーは消せない", async () => {
    await withRepo(async ({ repo }) => {
      const result = await removeWorktree({ repoRoot: repo, path: repo, force: true });
      expect(result.ok).toBe(false);
    });
  });
});

// 権限でディレクトリの削除を失敗させるため、権限を無視するrootとWindowsでは成り立たない
const canDenyByMode = process.platform !== "win32" && process.getuid?.() !== 0;

describe.skipIf(!canDenyByMode)("removeWorktree（gitがディレクトリを消しきれないとき）", () => {
  test("残りが.DS_Storeだけなら片付けて成功にする", async () => {
    await withRepo(async ({ dir, repo }) => {
      const parent = join(dir, "locked");
      const worktree = join(parent, "wt");
      await mkdir(parent);
      await git(repo, "worktree", "add", "-b", "other", worktree);
      await chmod(parent, 0o555);
      try {
        const removing = removeWorktree({ repoRoot: repo, path: worktree, force: false });
        // gitが登録を外すのはディレクトリの削除に失敗した後なので、ここから先は後始末だけが動く
        const admin = join(repo, ".git", "worktrees", "wt");
        while (await exists(admin)) await Bun.sleep(1);
        await writeFile(join(worktree, ".DS_Store"), "");
        await chmod(parent, 0o755);
        expect(await removing).toEqual({ ok: true });
        expect(await exists(worktree)).toBe(false);
      } finally {
        await chmod(parent, 0o755);
      }
    });
  });

  test("他のファイルが残っていれば消さずにパスを伝える", async () => {
    await withRepo(async ({ repo, worktree }) => {
      const locked = join(worktree, "locked");
      const file = join(locked, "keep.txt");
      await mkdir(locked);
      await writeFile(file, "a");
      await chmod(locked, 0o555);
      try {
        const result = await removeWorktree({ repoRoot: repo, path: worktree, force: true });
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.error).toContain(file);
        expect(await exists(file)).toBe(true);
      } finally {
        await chmod(locked, 0o755);
      }
    });
  });
});

describe("removeWorktreeLeftovers", () => {
  test("入れ子の.DS_Storeと空ディレクトリを消す", async () => {
    await withRepo(async ({ dir }) => {
      const root = join(dir, "left");
      await mkdir(join(root, "a", "b"), { recursive: true });
      await writeFile(join(root, ".DS_Store"), "");
      await writeFile(join(root, "a", "b", ".DS_Store"), "");
      expect(await removeWorktreeLeftovers(root)).toEqual({ removed: true, kept: [] });
      expect(await exists(root)).toBe(false);
    });
  });

  test("他のファイルがあれば残す", async () => {
    await withRepo(async ({ dir }) => {
      const root = join(dir, "left");
      await mkdir(root);
      await writeFile(join(root, ".DS_Store"), "");
      await writeFile(join(root, "server.log"), "a");
      expect(await removeWorktreeLeftovers(root)).toEqual({
        removed: false,
        kept: [join(root, "server.log")],
      });
      expect(await exists(join(root, "server.log"))).toBe(true);
    });
  });
});

describe("deleteBranch", () => {
  test("マージ済みのブランチはforce無しで消せる", async () => {
    await withRepo(async ({ repo, worktree }) => {
      await removeWorktree({ repoRoot: repo, path: worktree, force: false });
      expect(await deleteBranch({ repoRoot: repo, branch: "feature", force: false })).toEqual({
        ok: true,
      });
    });
  });

  test("未マージのブランチはforceが要る", async () => {
    await withRepo(async ({ repo, worktree }) => {
      await git(worktree, "commit", "--allow-empty", "-m", "unmerged");
      await removeWorktree({ repoRoot: repo, path: worktree, force: false });
      const failed = await deleteBranch({ repoRoot: repo, branch: "feature", force: false });
      expect(failed.ok).toBe(false);
      expect(await deleteBranch({ repoRoot: repo, branch: "feature", force: true })).toEqual({
        ok: true,
      });
    });
  });

  test("ワークツリーが残っているブランチは消せない", async () => {
    await withRepo(async ({ repo }) => {
      const result = await deleteBranch({ repoRoot: repo, branch: "feature", force: true });
      expect(result.ok).toBe(false);
    });
  });
});

describe("runRemoveHooks", () => {
  const original = process.cwd();
  afterEach(() => process.chdir(original));

  const ctx = { repoRoot: "/repo", worktreePath: "/repo@feature", branch: "feature", force: false };

  test("フックを順に渡したcwdで実行し、全部成功ならnull", async () => {
    const dir = realpathSync(await mkdtemp(join(tmpdir(), "niwaterm-remove-hook-")));
    try {
      const calls: string[] = [];
      const result = await runRemoveHooks(
        [
          (received) => {
            calls.push(`first:${process.cwd()}:${received.branch}`);
          },
          async () => {
            calls.push(`second:${process.cwd()}`);
          },
        ],
        ctx,
        dir,
      );
      expect(result).toBeNull();
      expect(calls).toEqual([`first:${dir}:feature`, `second:${dir}`]);
      expect(process.cwd()).toBe(original);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("最初に失敗したフックで止め、その理由を返す", async () => {
    const calls: string[] = [];
    const result = await runRemoveHooks(
      [
        () => {
          throw new Error("boom");
        },
        () => {
          calls.push("second");
        },
      ],
      ctx,
      original,
    );
    expect(result).toBe("boom");
    expect(calls).toEqual([]);
    expect(process.cwd()).toBe(original);
  });
});
