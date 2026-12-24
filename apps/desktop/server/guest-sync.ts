// 接続先のホストへ手元の設定を送り（packages/core/guest-config.ts）、接続先がその設定で関数を動かせるかを覚える。
// 接続先へ繋ぐたび（繋ぎ直しも含む）と、手元の設定を読み直すたびに送る

import { signal } from "nsh";
import {
  CONFIG_GUEST_LOAD,
  type GuestConfigAnswer,
  type GuestPayloadResult,
} from "../../../packages/core/guest-config";

/** 送り先の接続。繋ぎ直すと別のものになる */
export interface GuestTarget {
  call(method: string, params?: unknown): Promise<unknown>;
}

export interface GuestSyncOptions {
  /** 今の手元の設定から送るものを組む */
  payload(): GuestPayloadResult;
  log(message: string): void;
}

export interface GuestSync {
  /** `target`（接続先のホスト`hostId`への接続）へ今の手元の設定を送る */
  send(hostId: string, target: GuestTarget): void;
  /** 繋いでいる接続先すべてへ送り直す（手元の設定を読み直した） */
  resend(): void;
  /** `target`が手元の設定で関数を動かせるか（リアクティブ） */
  ready(target: GuestTarget): boolean;
  /** 接続先から外す（切断・削除） */
  forget(hostId: string): void;
}

function answerOf(value: unknown): GuestConfigAnswer | null {
  const v = value as Partial<GuestConfigAnswer> | null;
  return typeof v?.loaded === "boolean" ? { loaded: v.loaded, error: v.error ?? null } : null;
}

export function createGuestSync(options: GuestSyncOptions): GuestSync {
  /** ホストごとの最新の接続 */
  const targets = new Map<string, GuestTarget>();
  /** 手元の設定を一度でも読めた接続。読み直しに失敗しても、接続先は前に読めた設定を使い続ける */
  const readyTargets = signal<ReadonlySet<GuestTarget>>(new Set());
  let skippedReported = "";

  function markReady(target: GuestTarget): void {
    if (readyTargets().has(target)) return;
    readyTargets.set(new Set([...readyTargets(), target]));
  }

  function sendTo(hostId: string, target: GuestTarget): void {
    const built = options.payload();
    if (!built.ok) {
      options.log(`${hostId}: 手元の設定を送れません: ${built.error}`);
      return;
    }
    const skipped = built.skipped.join(", ");
    if (skipped !== "" && skipped !== skippedReported) {
      skippedReported = skipped;
      options.log(`設定ディレクトリの外のファイルは接続先へ送りません: ${skipped}`);
    }
    target.call(CONFIG_GUEST_LOAD, built.payload).then(
      (value) => {
        if (targets.get(hostId) !== target) return;
        const answer = answerOf(value);
        if (answer?.error)
          options.log(`${hostId}: 接続先で手元の設定を読めません: ${answer.error}`);
        if (answer?.loaded) markReady(target);
      },
      (err: unknown) => {
        // 送り物を受け取れない古いサーバー。関数は動かさないまま使う
        options.log(`${hostId}: 接続先へ手元の設定を送れません: ${String(err)}`);
      },
    );
  }

  return {
    send(hostId, target) {
      targets.set(hostId, target);
      sendTo(hostId, target);
    },
    resend() {
      for (const [hostId, target] of targets) sendTo(hostId, target);
    },
    ready: (target) => readyTargets().has(target),
    forget(hostId) {
      targets.delete(hostId);
    },
  };
}
