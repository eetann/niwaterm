// 接続先のホスト（別のPCのサーバーのtailnetでの待ち受け、ADR 0013）を指す`--host`。どのコマンドでも
// 使えるよう、サブコマンドの解釈より前に引数の先頭から取り出して環境変数`NIWATERM_HOST`へ移す

/** 接続先を指す環境変数。`--host`もこれに移す */
export const HOST_ENV = "NIWATERM_HOST";

/**
 * `args`の先頭の`--host <name>`・`--host=<name>`を取り除いた残りと、指されたホストを返す。
 * サブコマンドの後ろの`--host`は、そのコマンド自身のオプションと紛れないよう扱わない
 */
export function takeHostOption(args: readonly string[]): { args: string[]; host: string | null } {
  const rest = [...args];
  let host: string | null = null;
  while (rest.length > 0) {
    const first = rest[0] ?? "";
    if (first === "--host") {
      host = rest[1] ?? "";
      rest.splice(0, 2);
    } else if (first.startsWith("--host=")) {
      host = first.slice("--host=".length);
      rest.splice(0, 1);
    } else {
      break;
    }
  }
  return { args: rest, host };
}

/**
 * 接続先のホストを指しているか（`--host`・`NIWATERM_HOST`・`NIWATERM_SERVER_ADDRESS`）
 */
export function targetsRemoteHost(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env[HOST_ENV] || env["NIWATERM_SERVER_ADDRESS"]);
}

/**
 * `--host`を環境変数へ移し、接続先を指しているなら自分のタブのidを外す。タブのidはサーバーごとの連番なので、
 * 残すと「このコマンドを実行しているタブ」が接続先の同じ番号の別のタブを指してしまう。外すと、対象を省いた
 * コマンドは接続先のフォーカス中のタイル・タブを対象にする
 */
export function applyHostSelection(argv: string[], env: NodeJS.ProcessEnv): string[] {
  const { args, host } = takeHostOption(argv);
  if (host !== null) env[HOST_ENV] = host;
  if (targetsRemoteHost(env)) delete env["NIWATERM_TAB_ID"];
  return args;
}
