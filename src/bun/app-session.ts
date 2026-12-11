// アプリのタブ・ポップアップで使う端末セッション。
import type { CreateTerminalSession } from "../core/terminal-session";
import { cliConnectionEnv } from "./cli-connection-env";
import { createTerminalSession } from "./terminal-session";

/** タブ内で叩いたCLIがこのインスタンスへ繋がるよう、接続先の環境変数を足して端末セッションを作る */
export const createAppSession: CreateTerminalSession = (opts) =>
  createTerminalSession({ ...opts, env: { ...opts.env, ...cliConnectionEnv() } });
