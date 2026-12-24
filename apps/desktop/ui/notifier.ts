// OSのデスクトップ通知（`niwa notify`・設定の`niwa.notify`・アプリ自身の知らせ）。
// 通知元のタブを渡したものは、押すとそのタブを出し、載っているウィンドウを前面へ出す。
// 接続先のホストのタブの通知は、どのホストのものかも覚えておく（タブのidはサーバーごとの連番のため）

import { cleanup, Notifications } from "nsh";
import type { NiwaNotifyOptions } from "@niwaterm/config";

export interface Notifier {
  /** `hostId`は通知元のタブがあるホスト（自分のPCなら省く） */
  send(options: NiwaNotifyOptions, hostId?: string): void;
}

/** 通知のidの頭。押されたときにidからタブを引き戻す */
const TAB_PREFIX = "tab:";

/** 通知のidのうちホストとタブを分ける文字。ホストのid（`host-1`）にもタブのidにも現れない */
const HOST_SEPARATOR = "/";

/** 押された通知のidから、通知元のホストとタブを引き戻す。タブを渡さなかった通知ならnull */
export function tabOfNotificationId(id: string): { hostId: string | null; tabId: string } | null {
  if (!id.startsWith(TAB_PREFIX)) return null;
  const rest = id.slice(TAB_PREFIX.length).replace(/#\d+$/u, "");
  const at = rest.indexOf(HOST_SEPARATOR);
  return at < 0
    ? { hostId: null, tabId: rest }
    : { hostId: rest.slice(0, at), tabId: rest.slice(at + 1) };
}

/** 押されたときにタブを引き戻せる通知のid */
export function notificationIdOf(seq: number, tabId?: string, hostId?: string): string {
  if (tabId === undefined) return `niwa#${seq}`;
  const host = hostId === undefined ? "" : `${hostId}${HOST_SEPARATOR}`;
  return `${TAB_PREFIX}${host}${tabId}#${seq}`;
}

export interface NotifierOptions {
  /** 押された通知の元のタブを出し、そのウィンドウを前面へ出す。`hostId`は接続先のホスト（自分のPCならnull） */
  showTab(tabId: string, hostId: string | null): void;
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
        const tab = tabOfNotificationId(id);
        if (tab) options.showTab(tab.tabId, tab.hostId);
      }),
    );
  } catch (err) {
    console.error(`[notify] 通知の押下を受け取れません: ${String(err)}`);
  }
  return {
    send(n, hostId) {
      seq++;
      // 同じidは前の通知を置き換えるので、毎回変える
      const id = notificationIdOf(seq, n.tabId, hostId);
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
