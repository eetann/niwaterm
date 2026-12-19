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
import {
  type ComponentKind,
  componentValuesOf,
  GUI_COMPONENT_VALUES,
  type RemoteCall,
  remoteComponentEvaluator,
  type RemoteHandles,
  remoteHandlesOf,
} from "../../../packages/core/config-remote";
import { buildConfigSummary, type ConfigSummary } from "../../../packages/core/config-summary";
import {
  type ComponentEvaluator,
  createStatusBar,
  type CreateStatusBarOptions,
  resolvedStatusBarConfigOf,
  type StatusBarHandle,
} from "../../../packages/core/status-bar";
import {
  createSidebarToolbar,
  resolvedSidebarToolbarConfigOf,
  type SidebarToolbarHandle,
} from "../../../packages/core/sidebar-toolbar";
import { type CreateNiwaApiDeps, isNiwa } from "../../../packages/core/niwa-api";
import type { HostPlatform } from "../../../packages/core/host-platform";
import type { NiwaUiHost } from "../../../packages/core/niwa-ui";
import type { WorkspaceManager } from "../../../packages/core/workspace-manager";
import { copyToClipboard } from "../terminal/clipboard";
import { runShellCommand } from "../terminal/shell-run";
import { watchUserConfig } from "./user-config";

/** 設定の`niwa.clipboard`が読み書きするOSのクリップボード */
export const hostClipboard: CreateNiwaApiDeps["clipboard"] = {
  read: () => Clipboard.readText(),
  write: (text) => copyToClipboard(text),
};

const MIN_FONT_SIZE = 6;
const MAX_FONT_SIZE = 48;
const FONT_SIZE_STEP = 1;

function clampFontSize(size: number): number {
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, size));
}

export interface AppConfigOptions {
  /** 手元で動かしているモデル。GUIがサーバーのクライアントのときはnull（設定の反映はサーバーのモデルが行う） */
  manager: WorkspaceManager | null;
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
  /**
   * サーバーへの呼び出し。あれば設定の関数（キー割り当て・ホバーボタン・ステータスバー等）はサーバーの設定VMで
   * 動かし、この設定VMは関数を除いた定義を描くのに使う（packages/core/config-remote.ts）
   */
  server?: RemoteCall | null;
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
  /** ステータスバーの評価器。サーバーへ繋いでいればサーバーが評価する */
  createStatusBar(next: ResolvedConfig, opts: CreateStatusBarOptions): StatusBarHandle;
  /** サイドバーのツールバーの評価器。サーバーへ繋いでいればサーバーが評価する */
  createSidebarToolbar(
    next: ResolvedConfig,
    opts: Omit<CreateStatusBarOptions, "hidden">,
  ): SidebarToolbarHandle;
  /** サーバーから回ってくる、部品の評価した値（`gui.component.values`）の受け口 */
  serverHandlers: Record<string, (params: unknown) => Promise<unknown>>;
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
  const server = options.server ?? null;
  // 帯を張るホバーボタンの答えがサーバーから届いた回数。描画が読み、届いたら引き直させる
  const hoverAnswers = signal(0);
  const remoteHandles = (local: ResolvedConfig, call: RemoteCall): RemoteHandles => {
    const handles = remoteHandlesOf(local, call, {
      onHoverButtonsAnswered: () => hoverAnswers.update((n) => n + 1),
      log: (message) => console.error(`[config] ${message}`),
    });
    const hover = handles.hoverButtonsHandle;
    return {
      ...handles,
      hoverButtonsHandle: {
        ...hover,
        activeIdsByTab: (contexts) => {
          hoverAnswers();
          return hover.activeIdsByTab(contexts);
        },
      },
    };
  };
  /** サーバーで評価する部品の、値を受け取る先（最後に作った評価器のもの） */
  const componentSenders: Partial<Record<ComponentKind, CreateStatusBarOptions["send"]>> = {};
  function remoteEvaluator(
    call: RemoteCall,
    kind: ComponentKind,
    components: readonly { id: string }[],
    opts: Omit<CreateStatusBarOptions, "hidden"> & { hidden?: boolean },
  ): ComponentEvaluator {
    componentSenders[kind] = opts.send;
    return remoteComponentEvaluator(
      call,
      {
        kind,
        itemIds: components.map((c) => c.id),
        homeDirOf: opts.homeDirOf,
        hidden: opts.hidden ?? false,
      },
      (message) => console.error(`[${kind}] ${message}`),
    );
  }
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
    const local = resolveConfig(config as Parameters<typeof resolveConfig>[0], null, {
      host,
      detectedShellProfiles: detected,
      niwaApi: {
        workspaceManager: options.manager,
        clipboard: hostClipboard,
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
    return server === null ? local : { ...local, ...remoteHandles(local, server) };
  }

  const resolved = signal<ResolvedConfig>(resolve(null));
  vmHost.niwa = resolved().niwa;

  function apply(config: unknown): void {
    lastConfig = config;
    const next = resolve(config);
    vmHost.niwa = next.niwa;
    resolved.set(next);
    // 起動済みのタブはスクロールバックの上限を読み直さないため、ここで配って回る
    options.manager?.applyMaxScrollback(next.terminal.scrollback);
    // 自動名は付いた時点の方式で固定されるので、方式を変えた分をここで付け直す
    options.manager?.refreshBoardAutoNames();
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
    createStatusBar(next, opts) {
      if (server === null) return createStatusBar(next.statusBar, next.niwa, opts);
      const definition = next.statusBar;
      return {
        ...remoteEvaluator(server, "statusBar", definition.components, opts),
        resolved: () => resolvedStatusBarConfigOf(definition),
      };
    },
    createSidebarToolbar(next, opts) {
      if (server === null) return createSidebarToolbar(next.sidebarToolbar, next.niwa, opts);
      const definition = next.sidebarToolbar;
      return {
        ...remoteEvaluator(server, "sidebarToolbar", definition.components, opts),
        resolved: () => resolvedSidebarToolbarConfigOf(definition),
      };
    },
    serverHandlers: {
      [GUI_COMPONENT_VALUES]: async (params) => {
        const received = componentValuesOf(params);
        if (received === null) throw new Error(`${GUI_COMPONENT_VALUES}: malformed params`);
        componentSenders[received.kind]?.(received.windowId, received.values);
        return null;
      },
    },
  };
}
