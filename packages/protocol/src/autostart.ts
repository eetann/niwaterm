// ログインしたときにサーバーを起動させる登録（apps/server/src/autostart.rs）。登録はOSのもの
// （Windowsのスタートアップ、macOSのLaunchAgent）で、PCごとに決まる

/** 登録してあるか。答えは`AutostartStatus` */
export const SERVER_AUTOSTART_SHOW = "server.autostart.show";

/** 登録する・外す。`params`は`AutostartSetParams`。答えは`AutostartStatus` */
export const SERVER_AUTOSTART_SET = "server.autostart.set";

export interface AutostartSetParams {
  enabled: boolean;
}

export interface AutostartStatus {
  enabled: boolean;
  /** 登録してあるもの（Windowsは起動するコマンド、macOSはplistのパス）。登録していなければnull */
  command: string | null;
}

export function autostartSetParamsOf(params: unknown): AutostartSetParams | null {
  const enabled = (params as { enabled?: unknown } | null)?.enabled;
  return typeof enabled === "boolean" ? { enabled } : null;
}

export function autostartStatusOf(value: unknown): AutostartStatus | null {
  const v = value as Partial<AutostartStatus> | null;
  if (typeof v?.enabled !== "boolean") return null;
  if (v.command !== null && typeof v.command !== "string") return null;
  return { enabled: v.enabled, command: v.command ?? null };
}
