// コアのテストが使うテストAPI。テストランナーを替えるときの差し替え口がここだけで済むよう、
// コアのテストは"bun:test"を直接importしない。
export { afterEach, beforeEach, describe, expect, test } from "bun:test";

export interface CapturedConsoleLog {
  /** 出力1回ぶんの引数を空白で連結したもの */
  lines: string[];
  restore(): void;
}

/** console.logの出力を止めて記録する。テストの最後に必ずrestoreを呼ぶ */
export function captureConsoleLog(): CapturedConsoleLog {
  const original = console.log;
  const lines: string[] = [];
  console.log = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  return {
    lines,
    restore() {
      console.log = original;
    },
  };
}
