// packages/core/などBunの外で動くコードが使ってよいグローバルと標準モジュールの一覧（tsconfig.core.json専用）。
// BunとnshのQuickJSの両方にあるものだけを宣言する。サーバーのQuickJSに無いものはapps/server/js/main.tsが足す。

declare const console: {
  log(...args: unknown[]): void;
  error(...args: unknown[]): void;
};

declare function setTimeout(fn: () => void, ms?: number): number;
declare function clearTimeout(id: number | undefined): void;
declare function setInterval(fn: () => void, ms?: number): number;
declare function clearInterval(id: number | undefined): void;
declare function queueMicrotask(fn: () => void): void;

declare class URL {
  constructor(url: string, base?: string);
  readonly protocol: string;
}

declare class TextDecoder {
  constructor(encoding?: string);
  decode(bytes?: Uint8Array): string;
}

declare class TextEncoder {
  encode(text?: string): Uint8Array;
}

declare module "path" {
  export function basename(path: string): string;
  export function dirname(path: string): string;
  export function isAbsolute(path: string): boolean;
  export function resolve(...paths: string[]): string;
}
