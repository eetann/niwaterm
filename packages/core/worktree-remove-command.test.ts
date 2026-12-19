import { describe, expect, test } from "./testing";
import { buildWorktreeRemoveInvocation, cliCommandName } from "./worktree-remove-command";

describe("cliCommandName", () => {
  test("wipはniwa-dev、それ以外はniwa", () => {
    expect(cliCommandName("niwaterm-wip")).toBe("niwa-dev");
    expect(cliCommandName("niwaterm-daily")).toBe("niwa");
    expect(cliCommandName("niwaterm")).toBe("niwa");
  });
});

describe("buildWorktreeRemoveInvocation", () => {
  test("親ディレクトリで開き、ディレクトリ名を--cwdに渡す", () => {
    expect(
      buildWorktreeRemoveInvocation("niwaterm", "/repo-worktrees/feat-x", {
        deleteBranch: false,
        force: false,
      }),
    ).toEqual({ cwd: "/repo-worktrees", command: "niwa worktree remove --cwd 'feat-x' ." });
  });

  test("ブランチ削除と強制削除のフラグを付ける", () => {
    expect(
      buildWorktreeRemoveInvocation("niwaterm-wip", "/repo-worktrees/feat-x", {
        deleteBranch: true,
        force: true,
      })?.command,
    ).toBe("niwa-dev worktree remove --delete-branch --force --cwd 'feat-x' .");
  });

  test("単一引用符を含む名前は組み立てない", () => {
    expect(
      buildWorktreeRemoveInvocation("niwaterm", "/w/it's", { deleteBranch: false, force: false }),
    ).toBeNull();
  });
});
