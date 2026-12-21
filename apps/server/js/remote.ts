// tailnetでの待ち受け（`server.remote.*`）を、Rust側の`__host.remote`へ頼む。
// 開くにはTailscaleへの問い合わせが要るので、答えは後から`__niwaServer.remote(id, …)`で届く

import type { RemoteAnswer, RemoteStatus } from "../../../packages/protocol/src/remote";

export interface RemoteHost {
  remote(id: number, request: string): void;
}

export type RemoteRequest = { op: "open"; port?: number } | { op: "close" } | { op: "show" };

export interface RemoteControl {
  /** 答えの`error`があれば投げる */
  request(request: RemoteRequest): Promise<RemoteStatus>;
  /** Rust側からの答え（`RemoteAnswer`のJSON） */
  done(id: number, text: string): void;
}

export function createRemoteControl(host: RemoteHost): RemoteControl {
  const waiting = new Map<number, (answer: RemoteAnswer) => void>();
  let next = 0;
  return {
    async request(request) {
      next += 1;
      const id = next;
      const answer = await new Promise<RemoteAnswer>((resolve) => {
        waiting.set(id, resolve);
        host.remote(id, JSON.stringify(request));
      });
      if (answer.error !== null) throw new Error(answer.error);
      return answer.status;
    },
    done(id, text) {
      const resolve = waiting.get(id);
      if (resolve === undefined) return;
      waiting.delete(id);
      resolve(JSON.parse(text) as RemoteAnswer);
    },
  };
}
