export interface WaitOptions {
  timeoutMs?: number;
  intervalMs?: number;
  /** タイムアウト時のエラーに載せる説明 */
  message?: string;
}

/**
 * checkがundefined・null・false以外を返すまで繰り返し、その値を返す。
 * 固定のsleepで待つと、遅い環境では足りず速い環境では無駄になるため、状態を見て待つ
 */
export async function waitFor<T>(
  check: () => Promise<T | undefined | null | false> | T | undefined | null | false,
  options: WaitOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const intervalMs = options.intervalMs ?? 100;
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  // oxlint-disable-next-line landmines/no-unsignaled-poll -- 相手は別プロセスのアプリで、CLI越しに見える状態が変わったことを知らせる口が無い
  for (;;) {
    try {
      const value = await check();
      if (value !== undefined && value !== null && value !== false) return value;
    } catch (err) {
      lastError = err;
    }
    if (Date.now() >= deadline) {
      const detail = lastError instanceof Error ? `（最後のエラー: ${lastError.message}）` : "";
      throw new Error(`${options.message ?? "条件を満たしませんでした"}: ${timeoutMs}ms${detail}`);
    }
    await Bun.sleep(intervalMs);
  }
}
