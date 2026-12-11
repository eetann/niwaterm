// テスト用のgitリポジトリを用意する。gitはアプリではなくテストを流す環境の持ち物なので、
// 入っていない環境（gitを入れていないWindows実機など）ではgitを使うテストを飛ばす

/** テストを流す環境でgitを使えるか */
export const hasGit = Bun.which("git") !== null;

export async function git(cwd: string, args: string[]): Promise<void> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "ignore",
    stderr: "pipe",
    windowsHide: true,
  });
  if ((await proc.exited) !== 0) {
    throw new Error(
      `git ${args.join(" ")}が失敗しました: ${await new Response(proc.stderr).text()}`,
    );
  }
}

/** ブランチbranchに空のコミットが1つあるリポジトリをdirに作る */
export async function initRepo(dir: string, branch: string): Promise<void> {
  await git(dir, ["init", "-q", "-b", branch]);
  await git(dir, ["config", "user.email", "e2e@example.invalid"]);
  await git(dir, ["config", "user.name", "e2e"]);
  await git(dir, ["commit", "-q", "--allow-empty", "-m", "init"]);
}
