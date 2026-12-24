// サーバーへの接続を保ち、切れたら間を空けて繋ぎ直す。GUIが自分のPCのサーバーと接続先のホストのサーバーへ
// 繋ぐのに使う。繋ぐ処理と、繋いだものが切れるのを待つ処理は呼ぶ側が渡す

/** 繋ぎ直すまでの間。使い切ったら最後の値で繰り返す */
export const RECONNECT_DELAYS_MS: readonly number[] = [1000, 2000, 5000, 10_000];

export type HostLinkState<T> =
  /** 繋いでいる途中。`attempt`は何回目か（最初の接続が1） */
  | { kind: "connecting"; attempt: number; everConnected: boolean }
  | { kind: "connected"; connection: T }
  /** 繋げなかった・切れたので、`retryAt`（`now()`の値）に繋ぎ直す */
  | { kind: "waiting"; attempt: number; everConnected: boolean; error: string; retryAt: number }
  /** `close`で閉じた */
  | { kind: "closed" };

export interface HostLinkOptions<T> {
  connect(): Promise<T>;
  /** 繋いだものが切れたら決着する。理由を返す */
  dropped(connection: T): Promise<string>;
  /** 閉じる。切れた後のものにも呼ぶ */
  release(connection: T): void;
  onChange(state: HostLinkState<T>): void;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
  now(): number;
  delays?: readonly number[];
}

export interface HostLink<T> {
  state(): HostLinkState<T>;
  /** 待っている間なら、すぐに繋ぎ直す */
  retryNow(): void;
  /** 閉じる。以降は繋ぎ直さない */
  close(): void;
}

/** すぐに繋ぎ始める */
export function createHostLink<T>(options: HostLinkOptions<T>): HostLink<T> {
  const delays = options.delays ?? RECONNECT_DELAYS_MS;
  let state: HostLinkState<T> = { kind: "connecting", attempt: 1, everConnected: false };
  let timer: unknown = null;
  let everConnected = false;
  /** 繋ぐたびに増やす。閉じた後・繋ぎ直した後に古い試みの結果が届いても捨てる */
  let generation = 0;

  const set = (next: HostLinkState<T>) => {
    state = next;
    options.onChange(next);
  };

  function wait(attempt: number, error: string): void {
    const delay = delays[Math.min(attempt - 1, delays.length - 1)] ?? 0;
    set({ kind: "waiting", attempt, everConnected, error, retryAt: options.now() + delay });
    timer = options.setTimeout(() => {
      timer = null;
      connect(attempt + 1);
    }, delay);
  }

  function connect(attempt: number): void {
    generation += 1;
    const mine = generation;
    set({ kind: "connecting", attempt, everConnected });
    options.connect().then(
      (connection) => {
        if (mine !== generation || state.kind === "closed") {
          options.release(connection);
          return;
        }
        everConnected = true;
        set({ kind: "connected", connection });
        void options.dropped(connection).then((reason) => {
          options.release(connection);
          if (mine !== generation || state.kind === "closed") return;
          // 繋がっていたものが切れたら、1回目の間から数え直す
          wait(1, reason);
        });
      },
      (err: unknown) => {
        if (mine !== generation || state.kind === "closed") return;
        wait(attempt, err instanceof Error ? err.message : String(err));
      },
    );
  }

  connect(1);

  return {
    state: () => state,
    retryNow() {
      if (state.kind !== "waiting") return;
      if (timer !== null) options.clearTimeout(timer);
      timer = null;
      connect(state.attempt + 1);
    },
    close() {
      if (state.kind === "closed") return;
      if (timer !== null) options.clearTimeout(timer);
      timer = null;
      const current = state;
      generation += 1;
      set({ kind: "closed" });
      if (current.kind === "connected") options.release(current.connection);
    },
  };
}
