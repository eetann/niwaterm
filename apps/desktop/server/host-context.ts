// 表示中のホスト（接続先のホストを見ているならそのPC）の、OS・アプリ名・ホームなど。パスを組む・CLIのコマンドを
// 組む・レイアウトを探すといった、ホストPCのものとして扱うべき処理が引く。自分のPCを見ている間はnull

import type { HostPlatform } from "../../../packages/core/host-platform";
import type { LayoutListEntry } from "../../../packages/core/layout-presets";
import type { TunnelUrlMapper } from "../../../packages/core/localhost-tunnel";

export interface RemoteHostContext {
  platform: HostPlatform;
  appVariant: string;
  homeDir: string | null;
  /** \`cwd\`から見える起動時レイアウトのプリセット（ホストPCのディスクで探す） */
  listLayouts(cwd: string | null): Promise<LayoutListEntry[]>;
  /** ブラウザタブの`localhost`をホストPCの開発サーバーへ向ける読み替え（接続ごとに中継を開く） */
  tunnelUrls: TunnelUrlMapper;
}

let source: () => RemoteHostContext | null = () => null;

/** 表示中のホストの引き方を決める（App.tsxが一度だけ呼ぶ） */
export function setRemoteHostContextSource(next: () => RemoteHostContext | null): void {
  source = next;
}

/** 表示中の接続先のホスト。自分のPCを見ているならnull */
export function remoteHostContext(): RemoteHostContext | null {
  return source();
}
