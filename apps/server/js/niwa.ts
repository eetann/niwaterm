// 設定を、GUIと同じくpackages/core/config-resolve.tsの`resolveConfig`で解く。設定の関数が呼ぶ`niwa.*`は
// そこで作る`niwa`（packages/core/niwa-api.ts）が答え、モデルへの操作はサーバーのモデルで、GUIにしか無い
// 機能（クリップボード・`niwa.ui`など）はattach中のGUIへ回す（packages/core/gui-niwa.ts）。
// 設定を読み直すたびに`niwa`を作り直すので、設定VMへは呼ばれた時点の`niwa`を渡す。

import type { NiwatermConfig, ShellProfile } from "@niwaterm/config";
import {
  createMemoryRememberedValuesStore,
  type RememberedValuesStore,
} from "../../../packages/core/command-templates";
import { type ResolvedConfig, resolveConfig } from "../../../packages/core/config-resolve";
import type { RemoteGuiNiwa } from "../../../packages/core/gui-niwa";
import type { HostPlatform } from "../../../packages/core/host-platform";
import { type CreateNiwaApiDeps, isNiwa } from "../../../packages/core/niwa-api";
import { bellEventOf } from "../../../packages/core/tab-context";
import type { TabId } from "../../../packages/core/tile-layout";
import type { WindowManager } from "./model";

export interface ServerNiwaOptions {
  platform: HostPlatform;
  /** 設定ファイル。`customViews[].path`などはこのディレクトリから引く。無ければnull */
  configEntry: string | null;
  manager: WindowManager;
  runShell: CreateNiwaApiDeps["runShell"];
  gui: RemoteGuiNiwa;
  /** コマンドテンプレートの前回入力値の覚え先。省略するとサーバーが動いている間だけ覚える */
  rememberedValues?: RememberedValuesStore;
  fileExists(path: string): boolean;
  /** 設定ファイルを読み直す */
  reload(): void;
  log(level: "log" | "error", message: string): void;
}

export interface ServerNiwa {
  /** 今の解決結果。設定が無い・読めなければ既定値 */
  resolved(): ResolvedConfig;
  /** 設定VMへ渡す`niwa`。読み直した後は新しい`niwa`を指す */
  vmHost: { readonly niwa: object; isNiwa(value: unknown): boolean };
  /** 設定ファイルを読めた（nullは設定ファイルが無い）。解き直して返す */
  apply(config: NiwatermConfig | null): ResolvedConfig;
  /** OSにあるシェルを見つけた。最後に読めた設定で解き直して返す */
  setDetectedShellProfiles(profiles: ShellProfile[]): ResolvedConfig;
  /** タブの端末がベルを鳴らした。設定の`niwa.on("bell")`か既定の処理へ渡す */
  bell(tabId: TabId): Promise<void>;
}

function dirname(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index > 0 ? path.slice(0, index) : path;
}

export function createServerNiwa(options: ServerNiwaOptions): ServerNiwa {
  const configDir = options.configEntry === null ? null : dirname(options.configEntry);
  const rememberedValues = options.rememberedValues ?? createMemoryRememberedValuesStore();
  let detected: ShellProfile[] = [];
  let lastConfig: NiwatermConfig | null = null;

  function resolve(config: NiwatermConfig | null): ResolvedConfig {
    return resolveConfig(config, null, {
      host: {
        platform: options.platform,
        resolveBackgroundImage: (value) => value.trim() || "none",
        resolveConfigFile: (path) => {
          const full = configDir === null ? path : `${configDir}/${path}`;
          return {
            path: full,
            url: `file:///${full.replace(/\\/gu, "/")}`,
            exists: options.fileExists(full),
          };
        },
      },
      detectedShellProfiles: detected,
      niwaApi: {
        ...options.gui.niwaApi,
        workspaceManager: options.manager,
        runShell: options.runShell,
        now: () => Date.now(),
        // CLIの接続先をタブの外のコマンドへ渡す手段は、CLIがサーバーへ繋ぐようになってから持つ
        getShellRunEnv: () => ({}),
        // 呼び出し元は設定VMの関数なので、その呼び出しが返ってから読み直す。実行中に読み直すと設定VMへ再入するため
        reloadConfig: () =>
          new Promise<void>((done) =>
            setTimeout(() => {
              options.reload();
              done();
            }, 0),
          ),
      },
      rememberedValues,
      openCommandTemplate: (id) => options.gui.niwaApi.openCommandTemplate(id),
    });
  }

  let current = resolve(null);

  return {
    resolved: () => current,
    vmHost: {
      get niwa() {
        return current.niwa;
      },
      isNiwa,
    },
    apply(config) {
      lastConfig = config;
      current = resolve(config);
      return current;
    },
    setDetectedShellProfiles(profiles) {
      detected = profiles;
      current = resolve(lastConfig);
      return current;
    },
    async bell(tabId) {
      const windowId = options.manager.windowIdOfTab(tabId);
      const focused = windowId !== null && (await options.gui.isWindowFocused(windowId));
      // 問い合わせている間に閉じたタブは知らせない
      const event = bellEventOf(options.manager, tabId, focused);
      if (!event) return;
      const config = current;
      try {
        if (config.bellHandler) await config.bellHandler(event);
        else config.runDefaultBell(event);
      } catch (err) {
        options.log("error", `[config] bell handler failed: ${String(err)}`);
      }
    },
  };
}
