// PTYを使わない子プロセス（packages/core/process-run.tsの`RunProcess`）を、Rust側の`__host.runProcess`で動かす。
// 終わるとRust側が`__niwaServer.process(id, …)`で結果を返す

import type { RunProcess } from "../../../packages/core/process-run";

export interface ProcessHost {
  runProcess(id: number, options: string): void;
}

export interface Processes {
  run: RunProcess;
  /** Rust側から終わった子プロセスの結果（JSON）を受ける */
  done(id: number, text: string): void;
}

export function createProcesses(host: ProcessHost): Processes {
  const waiting = new Map<number, (result: unknown) => void>();
  let next = 0;
  return {
    run(options) {
      next += 1;
      const id = next;
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        host.runProcess(id, JSON.stringify(options));
      });
    },
    done(id, text) {
      const resolve = waiting.get(id);
      if (resolve === undefined) return;
      waiting.delete(id);
      resolve(JSON.parse(text));
    },
  };
}
