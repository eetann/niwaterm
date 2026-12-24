// 設定VMのグローバルの型。設定ファイルをエディタで書くための型定義（scripts/build-config-types.ts）へ埋め込む。
// 実体はprelude.js（console・タイマー）とengine.rsのinstall_process（process）なので、そちらを変えたらここも揃える

interface Console {
  log(...data: unknown[]): void;
  info(...data: unknown[]): void;
  warn(...data: unknown[]): void;
  error(...data: unknown[]): void;
  debug(...data: unknown[]): void;
}
declare var console: Console;

declare function setTimeout<A extends unknown[]>(
  handler: (...args: A) => void,
  ms?: number,
  ...args: A
): number;
declare function setInterval<A extends unknown[]>(
  handler: (...args: A) => void,
  ms?: number,
  ...args: A
): number;
declare function clearTimeout(id: number | undefined): void;
declare function clearInterval(id: number | undefined): void;
declare function queueMicrotask(callback: () => void): void;

/** 実行中のOS・CPU・環境変数・カレントディレクトリ。Node.jsの`process`のうちこれだけを持つ */
declare var process: {
  readonly platform: "darwin" | "linux" | "win32";
  readonly arch: string;
  readonly env: Record<string, string | undefined>;
  cwd(): string;
};
