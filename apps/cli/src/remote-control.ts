// `niwa server remote`の表示（tailnetでの待ち受け、packages/protocol/src/remote.ts）

import type { RemoteStatus } from "../../../packages/protocol/src/remote";

/** `server remote show`・`open`が出す行 */
export function formatRemoteStatus(status: RemoteStatus): string[] {
  if (!status.open) {
    return status.port === null
      ? [`closed (default port ${status.defaultPort})`]
      : [`closed (opens again on port ${status.port})`];
  }
  const lines = [
    status.listening.length > 0
      ? `open on port ${status.port}`
      : `open on port ${status.port}, but not listening yet`,
  ];
  for (const address of status.listening) lines.push(`listening: ${address}`);
  if (status.opening) lines.push("opening...");
  if (status.lastError !== null) lines.push(`last error: ${status.lastError} (retrying)`);
  return lines;
}
