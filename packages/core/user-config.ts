// 設定ファイルを読み、変わるたびに読み直す（ホットリロード）。

import { isNiwatermConfig } from "./config-resolve";
import { type ConfigVmHost, createConfigVm, type OpenConfigVm } from "./config-vm";

/** 読み込んだファイルの変更の見張り（GUIはRust拡張の`ConfigWatcher`） */
export interface ConfigWatcher {
  /** 次に変わるまで待つ。見張りをやめたらfalse */
  changed(): Promise<boolean>;
  close(): void;
}

export interface UserConfigOptions {
  /** 設定ファイル（niwaterm.config.ts） */
  entry: string;
  /** `entry`を読む設定VMを作る */
  open: OpenConfigVm;
  /** `paths`のどれかが変わる・消える・現れるのを見張る */
  watch(paths: string[]): ConfigWatcher;
  host: ConfigVmHost;
  /** 読めたとき。設定ファイルが無ければnull。`files`は読んだファイル（設定ファイルとimportしたもの） */
  onLoad(config: unknown, files: readonly string[]): void;
  /** 読めなかったとき。直前に読めた設定はそのまま使い続けてよい */
  onError(message: string): void;
}

/** 設定ファイルを読み、変更を見張る。返す関数で見張りをやめる */
export interface UserConfigWatch {
  /** 見張りをやめる */
  stop(): void;
  /** 変化を待たずに今すぐ読み直す */
  reload(): void;
}

export function watchUserConfig(options: UserConfigOptions): UserConfigWatch {
  const vm = createConfigVm(options.open, options.host);
  let watcher: ConfigWatcher | undefined;
  // 読めなかったときも前に読めたファイルを見張り続ける。直した保存を拾うため
  let files: string[] = [];

  /** `w`が変化を知らせたら読み直す。差し替えた後の古い見張りの知らせは捨てる */
  function listen(w: ConfigWatcher): void {
    void w.changed().then((changed) => {
      if (changed && watcher === w) reload();
    });
  }

  function reload(): void {
    const result = vm.load((config) =>
      config === null || isNiwatermConfig(config)
        ? null
        : `NiwatermConfigの形のexportがありません: ${options.entry}`,
    );
    if ("error" in result) {
      if (result.files) files = result.files;
      options.onError(result.error);
    } else {
      files = result.files;
      options.onLoad(result.config, files);
    }
    watcher?.close();
    // 設定ファイル自体はいつも見張る。まだ無い・消えたファイルが作られたときに読むため
    watcher = options.watch([options.entry, ...files]);
    listen(watcher);
  }

  reload();
  return {
    stop() {
      watcher?.close();
      vm.dispose();
    },
    reload,
  };
}
