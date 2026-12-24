// GUIから繋ぐ接続先のホスト（別のPCのサーバーのtailnetでの待ち受け、ADR 0013）の一覧。状態ディレクトリの
// `hosts.json`（アプリ名ごと・PCごと）に覚える。設定ファイルに置かないのは、GUIから足したり消したりするため

/** 接続先のホスト1台 */
export interface RemoteHost {
  /** この一覧の中で振る番号（`host-1`など）。タブの見分けに使い、名前やアドレスを変えても変えない */
  id: string;
  /** タブに出す名前 */
  name: string;
  /** `host:port`（IPv6は`[addr]:port`） */
  address: string;
  /** 繋いでいるか。GUIを閉じたときに繋いでいたホストは、次に起動したときに繋ぎ直す */
  connected: boolean;
}

/** 状態ディレクトリに置くファイルの名前 */
export const HOSTS_FILE = "hosts.json";

const FILE_VERSION = 1;

/** `host:port`の形を確かめる。形が違えばnull */
export function parseHostAddress(text: string): { host: string; port: number } | null {
  const m = /^(?:\[([^\]]+)\]|([^:[\]\s]+)):(\d+)$/u.exec(text.trim());
  const port = Number(m?.[3]);
  const host = m?.[1] ?? m?.[2];
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

/** 形を整えたアドレス。比べるときと保存するときに使う */
export function normalizeHostAddress(text: string): string | null {
  const parsed = parseHostAddress(text);
  if (!parsed) return null;
  const host = parsed.host.includes(":") ? `[${parsed.host}]` : parsed.host;
  return `${host}:${parsed.port}`;
}

/** 名前を省いたときに使う名前（アドレスのホストの部分） */
export function defaultHostName(address: string): string {
  return parseHostAddress(address)?.host ?? address;
}

function isRemoteHost(value: unknown): value is RemoteHost {
  const v = value as Partial<RemoteHost> | null;
  return (
    typeof v?.id === "string" &&
    typeof v.name === "string" &&
    typeof v.address === "string" &&
    typeof v.connected === "boolean"
  );
}

/** `hosts.json`の中身を読む。無い・読めないときは空。形の違う項目は捨てる */
export function parseHostsFile(text: string | null): RemoteHost[] {
  if (text === null) return [];
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const hosts = (data as { hosts?: unknown } | null)?.hosts;
  if (!Array.isArray(hosts)) return [];
  const seen = new Set<string>();
  const out: RemoteHost[] = [];
  for (const host of hosts) {
    if (!isRemoteHost(host) || seen.has(host.id)) continue;
    const address = normalizeHostAddress(host.address);
    if (address === null) continue;
    seen.add(host.id);
    out.push({ ...host, address });
  }
  return out;
}

export function serializeHosts(hosts: readonly RemoteHost[]): string {
  return `${JSON.stringify({ version: FILE_VERSION, hosts }, null, 2)}\n`;
}

function nextHostId(hosts: readonly RemoteHost[]): string {
  let max = 0;
  for (const { id } of hosts) {
    const n = Number(/^host-(\d+)$/u.exec(id)?.[1] ?? 0);
    if (n > max) max = n;
  }
  return `host-${max + 1}`;
}

export type AddHostResult =
  | { ok: true; hosts: RemoteHost[]; host: RemoteHost }
  | { ok: false; error: string };

/**
 * 接続先を足して繋いだことにする。同じアドレスのホストが既にあれば、それを繋いだことにして返す
 * （名前を渡されたら付け直す）
 */
export function addHost(
  hosts: readonly RemoteHost[],
  addressText: string,
  name?: string,
): AddHostResult {
  const address = normalizeHostAddress(addressText);
  if (address === null) {
    return {
      ok: false,
      error: `「ホスト:ポート」の形で入れてください（例: my-desktop:47321、100.64.0.1:47321）: ${addressText}`,
    };
  }
  const trimmed = name?.trim() ?? "";
  const existing = hosts.find((h) => h.address === address);
  if (existing) {
    const host = { ...existing, name: trimmed || existing.name, connected: true };
    return { ok: true, hosts: hosts.map((h) => (h.id === host.id ? host : h)), host };
  }
  const host: RemoteHost = {
    id: nextHostId(hosts),
    name: trimmed || defaultHostName(address),
    address,
    connected: true,
  };
  return { ok: true, hosts: [...hosts, host], host };
}

export function removeHost(hosts: readonly RemoteHost[], id: string): RemoteHost[] {
  return hosts.filter((h) => h.id !== id);
}

export function renameHost(hosts: readonly RemoteHost[], id: string, name: string): RemoteHost[] {
  const trimmed = name.trim();
  if (trimmed === "") return [...hosts];
  return hosts.map((h) => (h.id === id ? { ...h, name: trimmed } : h));
}

export function setHostConnected(
  hosts: readonly RemoteHost[],
  id: string,
  connected: boolean,
): RemoteHost[] {
  return hosts.map((h) => (h.id === id ? { ...h, connected } : h));
}

/**
 * 名前・id・アドレスで接続先を探す。名前は大文字小文字を区別しない。見つからなければnull
 */
export function findHost(hosts: readonly RemoteHost[], query: string): RemoteHost | null {
  const trimmed = query.trim();
  const lower = trimmed.toLowerCase();
  const address = normalizeHostAddress(trimmed);
  return (
    hosts.find((h) => h.id === trimmed) ??
    hosts.find((h) => h.name.toLowerCase() === lower) ??
    (address === null ? undefined : hosts.find((h) => h.address === address)) ??
    null
  );
}
