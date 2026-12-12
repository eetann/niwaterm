// タブのシェルを起動するコマンドライン（argv）の組み立て。PTYの実装（Electrobun版のsrc/bun/pty.ts、
// nsh版のRust拡張）から共通で使う。

import type { HostPlatform } from "./host-platform";
import { windowsPathToWslMountPath } from "./wsl-cwd";

/**
 * 起動するシェルのコマンドライン。
 * Windowsにはログインシェルの概念が無いため、プロファイル読み込みは各シェルの既定に任せる。
 * shellはスペース区切りで単純分割する（クォート・エスケープ非対応）。WSLディストロ起動
 * （"wsl.exe -d Ubuntu"等）やシェルプロファイルの引数指定に対応するため
 */
export function shellCommand(shell: string | undefined, platform: HostPlatform): string[] {
  if (shell) {
    const parts = shell.split(" ").filter((s) => s.length > 0);
    if (parts.length > 0) return parts;
  }
  return platform === "win32" ? ["powershell.exe", "-NoLogo"] : ["/bin/zsh", "-il"];
}

/** PowerShellの二重引用符リテラル内でそのまま安全に使えるようエスケープする（バッククォートで`"`をエスケープ） */
function quoteForPowerShell(path: string): string {
  return `"${path.replaceAll("`", "``").replaceAll('"', '`"')}"`;
}

/** POSIXシェルのシングルクォートリテラル内でそのまま安全に使えるようエスケープする */
function quoteForPosixShell(path: string): string {
  return `'${path.replaceAll("'", `'\\''`)}'`;
}

/**
 * cmd（シェル起動コマンド配列）へ、シェルの対話セッションの代わりにcommandを実行させる引数を追記する。
 * 必ずapplyWslCdArg（--cdの追記）より後に呼ぶこと: wsl.exeの`-e`以降は全てLinux側でexecする
 * コマンドの引数として扱われるため、`--cd`は`-e`より前に無ければならない。
 */
export function appendCommandArgs(
  cmd: string[],
  command: string | undefined,
  captureStdoutTo: string | undefined,
): void {
  if (command === undefined) return;
  const head = cmd[0]?.toLowerCase();
  if (head === "powershell.exe" || head === "pwsh.exe") {
    const withCapture = captureStdoutTo
      ? `${command} > ${quoteForPowerShell(captureStdoutTo)}`
      : command;
    cmd.push("-Command", withCapture);
    return;
  }
  if (head === "wsl.exe") {
    // `-e`（--exec）で`bash -c 'exec "$SHELL" -l -i -c "<command>"'`という1コマンドに包んでexecする。
    // `--`は使わない: wsl.exeは`--`以降のコマンドラインをユーザーの既定シェルにもう一度解釈させるため、
    // commandの`$var`・`$(...)`・`"$@"`がbashへ届く前に展開されてしまう
    // （詳細: docs/known-issues/wsl-double-dash-reparses-command-in-default-shell.md）。
    // 外側のbashは$SHELL（ユーザーの実際のログインシェル）を展開してexecするだけのブートストラップ。
    // -l（ログイン）だけでは不十分: zsh/bashとも-cでコマンドを渡すと「非インタラクティブ」扱いになり、
    // インタラクティブシェル専用の初期化ファイル（.zshrc等。niwaterm CLI自身や、bun/cargo/pnpm/nvm等の
    // PATH追加は大抵ここにある）が読まれない。-i（インタラクティブ強制）を併用することで.zshrc等も
    // 読ませる（詳細: .mywork/work-logs/2026-08-22-tab-respawn-command-non-login-shell-path-issue.md）。
    // Windows側の絶対パス（tmpdir()由来）は/mnt/c/...形式に変換すればLinux側からも書き込める
    // （WSL2のデフォルトドライブマウント前提）。bash経由になる分、commandの内容はシェル構文
    // としてそのまま解釈される（パイプ・クォート等が使える）
    let withCapture = command;
    if (captureStdoutTo) {
      const wslPath = windowsPathToWslMountPath(captureStdoutTo);
      if (wslPath) withCapture = `${command} > ${quoteForPosixShell(wslPath)}`;
    }
    const inner = `exec "$SHELL" -l -i -c ${quoteForPosixShell(withCapture)}`;
    cmd.push("-e", "bash", "-c", inner);
    return;
  }
  // Unix系シェル(zsh/bash/fish等): -l（ログイン）だけでは不十分: -cでコマンドを渡すと
  // 「非インタラクティブ」扱いになり、インタラクティブシェル専用の初期化ファイル（.zshrc等。
  // niwaterm CLI自身や、bun/cargo/pnpm/nvm等のPATH追加は大抵ここにある）が読まれない。
  // -i（インタラクティブ強制）を併用することで.zshrc等も読ませる
  // （詳細: .mywork/work-logs/2026-08-22-tab-respawn-command-non-login-shell-path-issue.md）。
  // 実行完了でシェルは自動終了する
  const withCapture = captureStdoutTo
    ? `${command} > ${quoteForPosixShell(captureStdoutTo)}`
    : command;
  cmd.push("-l", "-i", "-c", withCapture);
}
