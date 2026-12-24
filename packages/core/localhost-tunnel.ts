// 接続先のホストを見ているときのブラウザタブで、`localhost:<port>`をホストPCの開発サーバーへ向ける。
// 手元の127.0.0.1に開いた中継（niwaterm_protocol::tunnel）のポートへ差し替えて開き、ページが移った先の
// URLは元のポートへ戻す（モデルに残すURL・URL欄には、ホストPCで見たときと同じURLを出すため）

const LOCALHOST_URL =
  /^(https?):\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?::(\d+))?([/?#].*)?$/iu;

interface LocalhostUrl {
  scheme: string;
  host: string;
  port: number;
  /** パス以降（無ければ空） */
  rest: string;
  /** ポートを書いていない（スキームの既定のポート） */
  defaultPort: boolean;
}

function parse(url: string): LocalhostUrl | null {
  const m = LOCALHOST_URL.exec(url.trim());
  if (!m) return null;
  const scheme = m[1]!.toLowerCase();
  const defaultPort = m[3] === undefined;
  const port = defaultPort ? (scheme === "https" ? 443 : 80) : Number(m[3]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { scheme, host: m[2]!.toLowerCase(), port, rest: m[4] ?? "", defaultPort };
}

export interface TunnelUrlMapper {
  /** ホストPCの`localhost`を指すURLなら、手元の中継のポートへ差し替える。中継を開けなければそのまま */
  toLocal(url: string): string;
  /** 手元の中継のポートを指すURLなら、ホストPCのポートへ戻す */
  fromLocal(url: string): string;
}

/**
 * `open(port)`はホストPCの`localhost:<port>`への中継を手元で待ち受け、そのポートを返す（開けなければnull）。
 * 同じポートは2度開かない
 */
export function createTunnelUrlMapper(open: (port: number) => number | null): TunnelUrlMapper {
  const localOf = new Map<number, number>();
  const remoteOf = new Map<number, LocalhostUrl>();
  return {
    toLocal(url) {
      const parsed = parse(url);
      if (!parsed) return url;
      let local = localOf.get(parsed.port);
      if (local === undefined) {
        const opened = open(parsed.port);
        if (opened === null) return url;
        local = opened;
        localOf.set(parsed.port, local);
        remoteOf.set(local, parsed);
      }
      // 0.0.0.0は手元のブラウザでは開けないので、手元でも同じく`localhost`で開く
      const host = parsed.host === "0.0.0.0" ? "localhost" : parsed.host;
      return `${parsed.scheme}://${host}:${local}${parsed.rest}`;
    },
    fromLocal(url) {
      const parsed = parse(url);
      const remote = parsed ? remoteOf.get(parsed.port) : undefined;
      if (!parsed || !remote) return url;
      const port = remote.defaultPort ? "" : `:${remote.port}`;
      return `${parsed.scheme}://${remote.host}${port}${parsed.rest}`;
    },
  };
}
