// OSのデスクトップ通知（`niwa notify`・設定の`niwa.notify`・アプリ自身の知らせ）。
// 通知元のタブを渡したものは、押すとそのタブを出し、載っているウィンドウを前面へ出す。

import { cleanup, Notifications } from "nsh";
import type { NiwaNotifyOptions } from "@niwaterm/config";

export interface Notifier {
  send(options: NiwaNotifyOptions): void;
}

/** 通知のidの頭。押されたときにidからタブを引き戻す */
const TAB_PREFIX = "tab:";

export interface NotifierOptions {
  /** 押された通知の元のタブを出し、そのウィンドウを前面へ出す */
  showTab(tabId: string): void;
}

export function createNotifier(options: NotifierOptions): Notifier {
  let seq = 0;
  // 初めて送るときに許可を求める。起動直後に聞くと、何の許可か分からないまま断られやすい
  let permission: Promise<boolean> | null = null;
  const allowed = (): Promise<boolean> => {
    const asked =
      permission ??
      Notifications.permission().then(async (p) =>
        p === "default" ? (await Notifications.requestPermission()) === "granted" : p === "granted",
      );
    permission = asked;
    return asked;
  };
  try {
    cleanup(
      Notifications.on("press", ({ id }) => {
        if (!id.startsWith(TAB_PREFIX)) return;
        const tabId = id.slice(TAB_PREFIX.length).replace(/#\d+$/u, "");
        options.showTab(tabId);
      }),
    );
  } catch (err) {
    console.error(`[notify] 通知の押下を受け取れません: ${String(err)}`);
  }
  return {
    send(n) {
      seq++;
      // 同じidは前の通知を置き換えるので、毎回変える
      const id = n.tabId === undefined ? `niwa#${seq}` : `${TAB_PREFIX}${n.tabId}#${seq}`;
      // nshの通知にサブタイトルの欄は無いので、本文の下の行にする
      const body = [n.body, n.subtitle].filter((s) => s !== undefined && s !== "").join("\n");
      allowed()
        .then((ok) => {
          if (!ok) {
            console.log(`[notify] 通知が許可されていません: ${n.title}`);
            return;
          }
          return Notifications.show({
            id,
            title: n.title,
            ...(body ? { body } : {}),
            ...(n.silent ? { silent: true } : {}),
          });
        })
        .catch((err: unknown) => console.error(`[notify] 通知を出せませんでした: ${String(err)}`));
    },
  };
}
