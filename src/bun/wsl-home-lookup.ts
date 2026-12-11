/** wsl.exeでディストロの既定ユーザーのホームを問い合わせる。失敗はnull */
export async function lookupWslHome(distro: string): Promise<string | null> {
  try {
    // `-e`はログインシェルを経由しないので、どのディストロにもある/bin/shの組み込みprintfで出す
    const proc = Bun.spawn(["wsl.exe", "-d", distro, "-e", "/bin/sh", "-c", 'printf %s "$HOME"'], {
      stdout: "pipe",
      stderr: "ignore",
      // 詳細: docs/known-issues/windows-spawn-console-window-steals-focus.md
      windowsHide: true,
    });
    // Linux側のプロセスが直接書く出力なので、wsl.exe自身のメッセージと違いUTF-8で届く
    const out = (await new Response(proc.stdout).text()).trim();
    if ((await proc.exited) !== 0 || !out.startsWith("/")) return null;
    return out;
  } catch (err) {
    console.log(`[bun] failed to look up WSL home of ${distro}: ${String(err)}`);
    return null;
  }
}
