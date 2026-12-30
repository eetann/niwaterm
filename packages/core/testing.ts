// コアのテストが使うテストAPI。テストランナーを替えるときの差し替え口がここだけで済むよう、
// コアのテストは"bun:test"を直接importしない。
import { jest } from "bun:test";

export { afterEach, beforeEach, describe, expect, test } from "bun:test";
export { createRecorder, type Recorder } from "./testing-recorder";

export interface FakeTimers {
  /** 時計を進め、その間に来るタイマーを呼ぶ */
  advance(ms: number): void;
  restore(): void;
}

/** タイマーを、手で進める時計で動かす。テストの最後に必ずrestoreを呼ぶ */
export function useFakeTimers(): FakeTimers {
  jest.useFakeTimers();
  return {
    advance: (ms) => void jest.advanceTimersByTime(ms),
    restore: () => void jest.useRealTimers(),
  };
}

export interface CapturedConsoleLog {
  /** 出力1回ぶんの引数を空白で連結したもの */
  lines: string[];
  restore(): void;
}

function captureConsole(method: "log" | "error"): CapturedConsoleLog {
  const original = console[method];
  const lines: string[] = [];
  console[method] = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  return {
    lines,
    restore() {
      console[method] = original;
    },
  };
}

/** console.logの出力を止めて記録する。テストの最後に必ずrestoreを呼ぶ */
export const captureConsoleLog = () => captureConsole("log");

/** console.errorの出力を止めて記録する。テストの最後に必ずrestoreを呼ぶ */
export const captureConsoleError = () => captureConsole("error");
