// WSLディストロのタブのホームディレクトリ（Linuxパス）を引く。bun本体のhomedir()はWindows側の
// `C:\Users\<user>`なので、WSLタブが報告するcwd（`/home/<user>/...`）を`~`へ縮める判定に使えない。
// ディストロごとに1回だけwsl.exeで問い合わせてキャッシュする。ユーザーはプロファイルの`-u`を見ず、
// ディストロの既定ユーザーのホームを引く（自動検出するプロファイルは`wsl.exe -d <name>`だけのため）。

import type { HostPlatform } from "./host-platform";
import { extractWslDistro } from "./wsl-cwd";

export interface WslHomeResolver {
  /**
   * 起動シェルコマンドがWSLプロファイルならそのディストロのホームを返す。
   * WSL以外・問い合わせ中・問い合わせ失敗はundefined。未問い合わせなら裏で問い合わせを始める
   */
  homeOf(shellCommand: string | undefined): string | undefined;
}

export interface CreateWslHomeResolverOptions {
  /** 問い合わせが終わってホームが分かった時に呼ぶ。表示を評価し直させる口 */
  onResolved(): void;
  /** ディストロのホームを問い合わせる。分からなければnull */
  lookup: (distro: string) => Promise<string | null>;
  /** 問い合わせが例外で終わったことを残す */
  log(message: string): void;
  platform: HostPlatform;
}

export function createWslHomeResolver(opts: CreateWslHomeResolverOptions): WslHomeResolver {
  const { platform, lookup } = opts;
  /** ディストロ名 → ホーム。問い合わせ中はundefined、失敗はnull（再問い合わせしない） */
  const homes = new Map<string, string | null | undefined>();

  return {
    homeOf(shellCommand) {
      if (platform !== "win32") return undefined;
      const distro = extractWslDistro(shellCommand);
      if (distro === null) return undefined;
      if (homes.has(distro)) return homes.get(distro) ?? undefined;
      homes.set(distro, undefined);
      void lookup(distro)
        .catch((err: unknown) => {
          opts.log(`${distro}のホームを引けません: ${String(err)}`);
          return null;
        })
        .then((home) => {
          homes.set(distro, home);
          if (home !== null) opts.onResolved();
        });
      return undefined;
    },
  };
}
