// テスト用の素のシェル（Windowsはpowershell.exe、macOSはbash）で同じことをさせるコマンド行。
// 打ち込んだ行そのものも画面に出るため、出力の目印（`LABEL=[...]`）は打ち込んだ行とは
// 一致しない形にしてある。

const isWindows = process.platform === "win32";

/** namesのうち値が設定されている環境変数の名前を`<label>=[A,B]`の形で出すコマンド */
export function setEnvNamesCommand(label: string, names: string[]): string {
  if (isWindows) {
    const list = names.map((name) => `'${name}'`).join(",");
    return `$n = @(${list}) | Where-Object { Test-Path "env:$_" }; echo "${label}=[$($n -join ',')]"`;
  }
  return `echo "${label}=[$(for v in ${names.join(" ")}; do [ -n "\${!v+x}" ] && printf '%s,' "$v"; done)]"`;
}

/** 環境変数の値を`<label>=[値]`の形で出すコマンド */
export function envValueCommand(label: string, name: string): string {
  return isWindows ? `echo "${label}=[$env:${name}]"` : `echo "${label}=[$${name}]"`;
}

/**
 * `<label>=[...]`の中身を読む。見つからなければundefined。
 * 狭いタイルでは長い値が折り返され、画面の内容に改行が混ざって取れるため、改行は取り除く
 */
export function pickBracketed(text: string, label: string): string | undefined {
  const matches = [...text.matchAll(new RegExp(`${label}=\\[([^\\]$]*)\\]`, "g"))];
  return matches.at(-1)?.[1]?.replace(/\r?\n/g, "");
}

/** 端末のベル（BEL）を鳴らすコマンド */
export function bellCommand(): string {
  return isWindows ? "[Console]::Write([char]7)" : "printf '\\a'";
}

/** markerを出力してから、しばらく終わらずに居座るコマンド（タブのプロセスを生かしておくため） */
export function echoAndStayCommand(marker: string): string {
  return isWindows ? `echo ${marker}; Start-Sleep 300` : `echo ${marker}; sleep 300`;
}

/**
 * 子プロセスを1つ起こして居座り、シェルと子のPIDを`<label>=[シェル,子]`の形で出すコマンド。
 * タブを閉じたときに、シェルだけでなく実行中のコマンドまで止まるかを確かめるのに使う
 */
export function spawnChildAndReportCommand(label: string): string {
  // 対話シェルのbashは履歴展開が有効で、`$!`のままだと後ろの`!]`・`!;`をイベント参照とみなして
  // 行ごと弾く。履歴展開は行の実行前にかかるので同じ行の`set +H`では防げず、`${!}`と書いて避ける
  return isWindows
    ? `$c = Start-Process powershell.exe -ArgumentList '-NoProfile','-Command','Start-Sleep 300' -NoNewWindow -PassThru; echo "${label}=[$PID,$($c.Id)]"; $c.WaitForExit()`
    : `sleep 300 & echo "${label}=[$$,\${!}]"; wait`;
}

/** secondsだけ待ってからmarkerを出力して終わるコマンド */
export function sleepThenEchoCommand(seconds: number, marker: string): string {
  return isWindows ? `Start-Sleep ${seconds}; echo ${marker}` : `sleep ${seconds}; echo ${marker}`;
}

/** カレントディレクトリを`<label>=[パス]`の形で出すコマンド */
export function cwdCommand(label: string): string {
  // PowerShellの$PWDも文字列の中ではパスとして展開される
  return `echo "${label}=[$PWD]"`;
}

/** `<prefix>1`〜`<prefix><count>`を1行ずつ出力するコマンド */
export function numberedLinesCommand(prefix: string, count: number): string {
  return isWindows
    ? `1..${count} | ForEach-Object { "${prefix}$_" }`
    : `for i in $(seq 1 ${count}); do echo "${prefix}$i"; done`;
}
