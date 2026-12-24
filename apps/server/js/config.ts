// 設定ファイルを評価する設定VM（Rust側のapps/server/src/config.rs）を、GUIのRust拡張の`ConfigVm`・
// `ConfigWatcher`と同じ形に包む。packages/core/config-vm.ts・user-config.tsをGUIと共有するため

import type { ConfigVmHost, NativeConfigVm, OpenConfigVm } from "../../../packages/core/config-vm";
import type { ConfigWatcher, watchUserConfig } from "../../../packages/core/user-config";

export interface ConfigHost {
  configOpen(
    entry: string,
    packageEntry: string,
    answer: (id: number, method: string, args: string) => string,
  ): number;
  configLoad(handle: number): string;
  configCommit(handle: number): void;
  configDiscard(handle: number): void;
  configCall(handle: number, id: number, args: string): string;
  configSettle(handle: number, request: number, ok: boolean, value: string): string;
  configRelease(handle: number, id: number): void;
  configDispose(handle: number): void;
  statFiles(paths: string[]): string;
}

/** 読み込んだファイルの変更を見比べる間隔（GUIの`ConfigWatcher`と同じ） */
const WATCH_INTERVAL_MS = 300;

/** `entry`を読む設定VMを作る関数 */
export function openConfigVm(host: ConfigHost, entry: string, packageEntry: string): OpenConfigVm {
  return (answer) => {
    const handle = host.configOpen(entry, packageEntry, (id, method, args) =>
      JSON.stringify(answer(id, method, JSON.parse(args)) ?? null),
    );
    const vm: NativeConfigVm = {
      load: () => JSON.parse(host.configLoad(handle)),
      commit: () => host.configCommit(handle),
      discard: () => host.configDiscard(handle),
      call: (id, args) => JSON.parse(host.configCall(handle, id, JSON.stringify(args ?? null))),
      settle: (request, ok, value) =>
        JSON.parse(host.configSettle(handle, request, ok, JSON.stringify(value ?? null))),
      release: (id) => host.configRelease(handle, id),
      dispose: () => host.configDispose(handle),
    };
    return vm;
  };
}

/** `paths`のどれかが変わる・消える・現れるのを、更新時刻と大きさを見比べて見張る */
export function watchFiles(host: ConfigHost, paths: string[]): ConfigWatcher {
  let last = host.statFiles(paths);
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wake: ((changed: boolean) => void) | undefined;

  // 見比べるのは`changed`を待っている間だけ。待っていない間の変化は、前に見たときとの違いとして次の`changed`で拾う
  function tick(): void {
    timer = undefined;
    if (closed || wake === undefined) return;
    const now = host.statFiles(paths);
    if (now === last) {
      timer = setTimeout(tick, WATCH_INTERVAL_MS);
      return;
    }
    last = now;
    const resolve = wake;
    wake = undefined;
    resolve(true);
  }

  return {
    changed() {
      if (closed) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        wake = resolve;
        if (timer === undefined) timer = setTimeout(tick, WATCH_INTERVAL_MS);
      });
    },
    close() {
      closed = true;
      clearTimeout(timer);
      timer = undefined;
      const resolve = wake;
      wake = undefined;
      resolve?.(false);
    },
  };
}

export interface ConfigStatus {
  /** 設定ファイル。`--config`を渡されなければnull */
  entry: string | null;
  /** 設定を読めているか（設定ファイルが無いときはfalse） */
  loaded: boolean;
  /** 最後に読み直したときの誤り。前に読めた設定はそのまま使い続ける */
  error: string | null;
}

export interface ServerConfigOptions {
  entry: string | null;
  /** `@niwaterm/config`として読ませるファイル。見つからなければnull */
  packageEntry: string | null;
  log(level: "log" | "error", message: string): void;
  /** 設定の関数へ渡す`niwa`。読み直すたびに作り直すので、呼ばれた時点の値を引く */
  niwa?: Pick<ConfigVmHost, "niwa" | "isNiwa">;
  /** 読めたとき。設定ファイルが無ければnull */
  onLoad?(config: unknown): void;
}

export interface ServerConfig {
  status(): ConfigStatus;
  /** 最初の読み込みが済んだ（読めなかった・設定ファイルが無いときも済んだものとする） */
  settled: Promise<void>;
  /** 変化を待たずに今すぐ読み直す（設定ファイルが無ければ何もしない） */
  reload(): void;
  /** 見張りをやめ、設定VMを捨てる */
  stop(): void;
}

/** 設定ファイルを読み、変わるたびに読み直す */
export function loadServerConfig(
  host: ConfigHost,
  options: ServerConfigOptions,
  watch: typeof watchUserConfig,
): ServerConfig {
  const status: ConfigStatus = { entry: options.entry, loaded: false, error: null };
  const idle: ServerConfig = {
    status: () => ({ ...status }),
    settled: Promise.resolve(),
    reload: () => {},
    stop: () => {},
  };
  const { entry, packageEntry } = options;
  if (entry === null) return idle;
  if (packageEntry === null) {
    status.error = "@niwaterm/configのソースが見つかりません";
    options.log("error", `[config] ${status.error}`);
    return idle;
  }
  let settle = () => {};
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const niwa = options.niwa;
  const watching = watch({
    entry,
    open: openConfigVm(host, entry, packageEntry),
    watch: (paths) => watchFiles(host, paths),
    host: {
      get niwa() {
        return niwa?.niwa ?? {};
      },
      isNiwa: (value) => niwa?.isNiwa?.(value) ?? false,
      log: (level, message) =>
        options.log(level === "error" || level === "warn" ? "error" : "log", `[config] ${message}`),
    },
    onLoad(config) {
      status.loaded = config !== null;
      status.error = null;
      options.onLoad?.(config);
      settle();
    },
    onError(message) {
      status.error = message;
      options.log("error", `[config] ${message}`);
      settle();
    },
  });
  return {
    status: () => ({ ...status }),
    settled,
    reload: watching.reload,
    stop: watching.stop,
  };
}
