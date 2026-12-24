// コマンドパレットから、別のPC・スマホから繋げるようにする（`niwa server remote open`/`close`と同じ）。
// ログインしたときにサーバーを起動する登録（`niwa server autostart set`/`clear`と同じ）もここに置く

import {
  type RemoteStatus,
  SERVER_REMOTE_CLOSE,
  SERVER_REMOTE_OPEN,
} from "../../../packages/protocol/src/remote";
import { SERVER_AUTOSTART_SET } from "../../../packages/protocol/src/autostart";
import type { NiwaUiToastRequest } from "../../../packages/core/niwa-ui";

export interface RemoteAccessOps {
  /** 続けてよければtrue */
  confirm(request: { title: string; description: string; okLabel: string }): Promise<boolean>;
  /** サーバーの制御チャネルの呼び出し */
  call(method: string, params?: unknown): Promise<unknown>;
  toast(request: NiwaUiToastRequest): void;
}

/** 知らせを出しておく時間(ms)。待ち受けのアドレスを書き写せるよう長めにする */
const TOAST_MS = 10_000;

/** 確かめてから開き、待ち受けたアドレスか開けなかった理由を知らせる */
export async function openRemoteAccess(ops: RemoteAccessOps): Promise<void> {
  const ok = await ops.confirm({
    title: "別のPC・スマホから繋げるようにしますか？",
    description:
      "このPCのTailscaleのアドレスで待ち受け、同じTailscaleアカウントでログインしたデバイスから、ここのタブを見て入力できるようにします。閉じるまで、niwatermを起動し直しても開いたままです。",
    okLabel: "開く",
  });
  if (!ok) return;
  try {
    const status = (await ops.call(SERVER_REMOTE_OPEN, {})) as RemoteStatus;
    ops.toast({
      title: "別のPC・スマホから繋げるようにしました",
      body: `待ち受けているアドレス: ${status.listening.join("、")}`,
      tone: "success",
      duration: TOAST_MS,
    });
  } catch (err) {
    ops.toast({
      title: "別のPC・スマホから繋げるようにできませんでした",
      body: errorMessage(err),
      tone: "destructive",
      duration: TOAST_MS,
    });
  }
}

/** 閉じて、結果を知らせる */
export async function closeRemoteAccess(ops: RemoteAccessOps): Promise<void> {
  try {
    await ops.call(SERVER_REMOTE_CLOSE);
    ops.toast({
      title: "別のPC・スマホからの接続を閉じました",
      body: "",
      tone: "info",
      duration: TOAST_MS,
    });
  } catch (err) {
    ops.toast({
      title: "別のPC・スマホからの接続を閉じられませんでした",
      body: errorMessage(err),
      tone: "destructive",
      duration: TOAST_MS,
    });
  }
}

/** ログインしたときにサーバーを起動するよう登録する・外し、結果を知らせる */
export async function setServerAutostart(ops: RemoteAccessOps, enabled: boolean): Promise<void> {
  try {
    await ops.call(SERVER_AUTOSTART_SET, { enabled });
    ops.toast({
      title: enabled
        ? "ログインしたときにサーバーを起動するようにしました"
        : "ログインしたときにサーバーを起動しないようにしました",
      body: enabled
        ? "このPCにログインすると、ウィンドウを開かなくても別のPC・niwaコマンドから繋げます"
        : "",
      tone: "success",
      duration: TOAST_MS,
    });
  } catch (err) {
    ops.toast({
      title: enabled
        ? "ログインしたときにサーバーを起動するようにできませんでした"
        : "ログインしたときにサーバーを起動しないようにできませんでした",
      body: errorMessage(err),
      tone: "destructive",
      duration: TOAST_MS,
    });
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
