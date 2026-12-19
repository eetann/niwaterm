// 設定ファイルを読み、コアのresolveConfigで解決した結果を配る。読み込みと変更検知は
// user-config.ts（設定VM）、解決の中身はpackages/core/config-resolve.ts。

import type { NiwaNotifyOptions, ShellProfile } from "@niwaterm/config";
import { Clipboard, computed, openUrl, signal } from "nsh";
import {
  type ResolvedAppearanceConfig,
  scaleLineHeight,
} from "../../../packages/config/src/appearance";
import {
  createMemoryRememberedValuesStore,
  type RememberedValuesStore,
} from "../../../packages/core/command-templates";
import {
  type ConfigHost,
  decideConfigLoadOutcome,
  type ResolvedConfig,
  resolveConfig,
} from "../../../packages/core/config-resolve";
import { buildConfigSummary, type ConfigSummary } from "../../../packages/core/config-summary";
import type { HostPlatform } from "../../../packages/core/host-platform";
import type { NiwaUiHost } from "../../../packages/core/niwa-ui";
import type { WorkspaceManager } from "../../../packages/core/workspace-manager";
import { copyToClipboard } from "../terminal/clipboard";
import { runShellCommand } from "../terminal/shell-run";
import { watchUserConfig } from "./user-config";

const MIN_FONT_SIZE = 6;
const MAX_FONT_SIZE = 48;
const FONT_SIZE_STEP = 1;

function clampFontSize(size: number): number {
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, size));
}

/** `niwa`のオブジェクトか（設定VMへ渡すときに`{ $niwa: true }`の目印にする） */
function isNiwa(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v["keybind"] === "function" &&
    typeof v["prefix"] === "function" &&
    typeof v["tab"] === "object"
  );
}

export interface AppConfigOptions {
  manager: WorkspaceManager;
  platform: HostPlatform;
  configDir: string;
  packageEntry: string | null;
  /** タブの外で動かすシェルコマンドの環境変数（CLIの接続先） */
  getShellRunEnv: () => Record<string, string>;
  /** `niwa.notify`。省略時はログに出すだけ */
  sendNotification?: (options: NiwaNotifyOptions) => void;
  /**
   * OSにあるシェル（WindowsのPowerShell・WSLディストロ）を見つける。見つかったら設定を解き直し、
   * 設定の`shell.profiles`と合わせて並べる
   */
  detectShellProfiles?: () => Promise<ShellProfile[]>;
  /** ファイルとしてあるか（`customViews[].path`の診断）。省略時は無いものとする */
  fileExists?: (path: string) => boolean;
  /** コマンドテンプレートの前回入力値の保存先。省略時はプロセス内だけで覚える */
  rememberedValues?: RememberedValuesStore;
  /** `niwa.commandTemplate.open`。テンプレートが定義済みのときだけ呼ばれる */
  openCommandTemplate?: (templateId: string) => void;
  /** `niwa.ui`のダイアログ・トーストを出す実体 */
  ui?: NiwaUiHost;
}

export interface AppConfig {
  /** 実行中のズームを反映したappearance */
  appearance: () => ResolvedAppearanceConfig;
  increaseFontSize(): number;
  decreaseFontSize(): number;
  resetFontSize(): number;
  /** `niwa config show`の中身 */
  summary(): ConfigSummary;
  /** 今の解決結果。設定が無い・読めなければ既定値 */
  resolved: () => ResolvedConfig;
  /** 設定ファイルの見張りを始める。返り値で止める */
  watch(): () => void;
  /** 設定ファイルを今すぐ読み直す（見張りを始める前は何もしない） */
  reload(): void;
}

export function createAppConfig(options: AppConfigOptions): AppConfig {
  let reloadNow = () => {};
  const host: ConfigHost = {
    platform: options.platform,
    // 画像はファイルのまま読ませる（theme/background.tsが描き方を振り分ける）
    resolveBackgroundImage: (value) => value.trim() || "none",
    resolveConfigFile: (path) => {
      const full = `${options.configDir}/${path}`;
      return {
        path: full,
        url: `file:///${full.replace(/\\/gu, "/")}`,
        exists: options.fileExists?.(full) ?? false,
      };
    },
  };
  const rememberedValues = options.rememberedValues ?? createMemoryRememberedValuesStore();
  const notify =
    options.sendNotification ??
    ((n: NiwaNotifyOptions) => console.log(`[notify] ${n.title ?? ""}: ${n.body ?? ""}`));
  // 設定VMが`niwa.*`を呼ぶ先。解決のたびに作り直されるniwaへ差し替える
  const vmHost = {
    niwa: {} as object,
    isNiwa,
    log: (level: string, message: string) => console.log(`[config] ${level}: ${message}`),
  };

  let detected: ShellProfile[] = [];
  /** 最後に読めた設定（見つけたシェルを足して解き直すため） */
  let lastConfig: unknown = null;

  function resolve(config: unknown): ResolvedConfig {
    return resolveConfig(config as Parameters<typeof resolveConfig>[0], null, {
      host,
      detectedShellProfiles: detected,
      niwaApi: {
        workspaceManager: options.manager,
        clipboard: {
          read: () => Clipboard.readText(),
          write: (text) => copyToClipboard(text),
        },
        runShell: runShellCommand,
        now: () => Date.now(),
        getShellRunEnv: options.getShellRunEnv,
        sendNotification: notify,
        // 呼び出し元は設定VMの関数（キーバインドのハンドラ）なので、その呼び出しが返ってから読み直す。
        // 実行中に読み直すと設定VMへ再入するため
        reloadConfig: () =>
          new Promise<void>((done) =>
            setTimeout(() => {
              reloadNow();
              done();
            }, 0),
          ),
        openLinkExternal: (url) => void openUrl(url),
        ui: options.ui,
      },
      rememberedValues,
      openCommandTemplate: (id) => options.openCommandTemplate?.(id),
    });
  }

  const resolved = signal<ResolvedConfig>(resolve(null));
  vmHost.niwa = resolved().niwa;

  function apply(config: unknown): void {
    lastConfig = config;
    const next = resolve(config);
    vmHost.niwa = next.niwa;
    resolved.set(next);
    // 起動済みのタブはスクロールバックの上限を読み直さないため、ここで配って回る
    options.manager.applyMaxScrollback(next.terminal.scrollback);
    // 自動名は付いた時点の方式で固定されるので、方式を変えた分をここで付け直す
    options.manager.refreshBoardAutoNames();
  }

  options.detectShellProfiles?.().then(
    (profiles) => {
      detected = profiles;
      apply(lastConfig);
    },
    (err: unknown) => console.error(`[config] シェルを見つけられませんでした: ${String(err)}`),
  );

  // 実行中のズーム（font-size increase等）。設定の大きさとは別に持ち、読み直しても戻さない
  const zoom = signal(0);
  const appearance = computed<ResolvedAppearanceConfig>(() => {
    const base = resolved().appearance;
    if (zoom() === 0) return base;
    const fontSize = clampFontSize(base.fontSize + zoom());
    return { ...base, fontSize, lineHeight: scaleLineHeight(base, fontSize) };
  });
  function adjustFontSize(delta: number): number {
    const base = resolved().appearance.fontSize;
    const next = clampFontSize(base + zoom() + delta);
    zoom.set(next - base);
    return next;
  }

  let loadError: string | null = null;
  let loaded = false;
  /** 設定ファイルを一度でも適用できたか。読めなかった知らせの文面（前の設定のままか、既定値か）を分ける */
  let applied = false;
  const configFile = `${options.configDir}/niwaterm.config.ts`;
  // 読み込みの結果をconsoleへ出すだけでは気づけないため、読めなくなったとき・直ったときに通知する
  const reportLoad = (error: string | null) => {
    const outcome = decideConfigLoadOutcome({
      configFile,
      loadError: error,
      previousError: loadError,
      alreadyApplied: applied,
    });
    loadError = error;
    if (outcome.notification) notify(outcome.notification);
  };

  return {
    resolved,
    appearance,
    increaseFontSize: () => adjustFontSize(FONT_SIZE_STEP),
    decreaseFontSize: () => adjustFontSize(-FONT_SIZE_STEP),
    resetFontSize: () => {
      zoom.set(0);
      return resolved().appearance.fontSize;
    },
    summary: () => {
      const r = resolved();
      return buildConfigSummary({
        configFile,
        configFileLoaded: loaded,
        loadError,
        diagnostics: r.diagnostics,
        appearance: appearance(),
        baseFontSize: r.appearance.fontSize,
        baseLineHeight: r.appearance.lineHeight,
        keybindings: r.keybindings,
        browser: r.browser,
        customViews: r.customViews,
        commandTemplates: r.commandTemplates.resolved(),
        defaultShell: r.defaultShell,
        shellProfiles: r.shellProfiles,
        layouts: r.layouts,
        mouse: r.mouse,
        workspaceDefaultCwd: r.workspaceDefaultCwd,
        board: r.board,
        resume: r.resume,
        sidebar: r.sidebar,
        terminal: r.terminal,
        statusBar: r.statusBar,
        sidebarToolbar: r.sidebarToolbar,
        link: r.link,
      });
    },
    watch() {
      if (!options.packageEntry) {
        console.error("[config] @niwaterm/configが見つからないため、設定ファイルを読みません");
        return () => {};
      }
      const watching = watchUserConfig({
        entry: configFile,
        packageEntry: options.packageEntry,
        host: vmHost,
        onLoad: (config) => {
          try {
            apply(config);
          } catch (err) {
            // 設定の中身ではなく解決の処理自体の不具合。前に読めた設定のままにする
            console.error(`[config] 設定を適用できませんでした: ${String(err)}`);
            notify({ title: "設定の再読み込みに失敗しました", body: String(err) });
            return;
          }
          loaded = config !== null;
          if (loaded) applied = true;
          reportLoad(null);
        },
        onError: (message) => {
          // 読めなかったときは前に読めた設定を使い続ける
          console.error(`[config] 設定ファイルを読めませんでした: ${message}`);
          reportLoad(message);
        },
      });
      reloadNow = watching.reload;
      return () => {
        reloadNow = () => {};
        watching.stop();
      };
    },
    reload: () => reloadNow(),
  };
}
