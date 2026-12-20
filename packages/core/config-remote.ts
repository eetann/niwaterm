// 設定の関数（キー割り当て・ホバーボタン・カスタムビュー・選択メニュー・コマンドテンプレート・リンク・
// ステータスバー・サイドバーのツールバー）を、サーバーの設定VMで動かす（ADR 0011）。GUIは同じ設定ファイルを
// 自分でも評価して関数を除いた定義（キーの表・部品の並びなど）を描くが、関数を呼ぶときは制御チャネルで
// サーバーへ頼む。呼ぶ側（GUI）と答える側（サーバー）の名前と形をここで揃える。
//
// 関数はどちらの設定VMでも`handler-N`のような評価順の番号で指すので、番号はGUIとサーバーで揃うとは限らない。
// GUIとサーバーの間では、ユーザーが付けたid（ボタン・部品・ビュー・テンプレート）か、キーの表と打つキーで指す。
//
// ステータスバーとツールバーの部品はサーバーが評価し、値を`gui.component.values`でGUIへ送る。評価に使う状況は
// GUIの描いている画面のものなので、GUIが送る。`builtin:cwd`を縮めるホームディレクトリはタブのシェルごとに
// GUIが引いている（WSLのホームはGUIのRust拡張が調べる）ので、状況と一緒に送る。

import type {
  CommandTemplateContext,
  CustomBindingRef,
  HoverButtonContext,
  KeybindingsConfig,
  NiwaLinkEvent,
  SelectionMenuContext,
  StatusBarContext,
  StatusBarValue,
} from "@niwaterm/config";
import type { PreparedCommandTemplate } from "./command-template";
import type { CommandTemplateSubmitResult, CommandTemplatesHandle } from "./command-templates";
import type { ResolvedConfig } from "./config-resolve";
import type { CustomViewCallResult, CustomViewHandlersHandle } from "./custom-view-handlers";
import { GuiUnavailableError } from "./ipc-handler";
import type { HoverButtonEntry, HoverButtonsHandle } from "./hover-buttons";
import type { SelectionMenuEntry, SelectionMenuHandle } from "./selection-menu";
import {
  type ComponentEvaluator,
  createStatusBar,
  type CreateStatusBarOptions,
} from "./status-bar";
import { createSidebarToolbar } from "./sidebar-toolbar";

/** 相手の`method`を呼び、答えを待つ */
export type RemoteCall = (method: string, params: unknown) => Promise<unknown>;

/** GUIがサーバーへ頼む呼び出しの名前 */
export const CONFIG_METHODS = {
  keybindRun: "config.keybind.run",
  hoverButtonsActive: "config.hoverButtons.active",
  hoverButtonsBuild: "config.hoverButtons.build",
  hoverButtonsRun: "config.hoverButtons.run",
  customViewRun: "config.customView.run",
  selectionMenuBuild: "config.selectionMenu.build",
  selectionMenuRun: "config.selectionMenu.run",
  commandTemplatePrepare: "config.commandTemplate.prepare",
  commandTemplateSubmit: "config.commandTemplate.submit",
  linkOpen: "config.link.open",
  componentUpdate: "config.component.update",
  componentResend: "config.component.resend",
  componentForget: "config.component.forget",
  componentRefresh: "config.component.refresh",
  componentSetHidden: "config.component.setHidden",
  componentRun: "config.component.run",
} as const;

/** サーバーがGUIへ送る、部品の評価した値 */
export const GUI_COMPONENT_VALUES = "gui.component.values";

/** サーバーで評価する部品の持ち主 */
export type ComponentKind = "statusBar" | "sidebarToolbar";

// ---- キー割り当ての関数 ----

/** 関数を割り当てられるキーの表 */
export type KeybindTable = "bindings" | "direct" | "copyMode" | "copyModeSearch";

const KEYBIND_TABLES: readonly KeybindTable[] = [
  "bindings",
  "direct",
  "copyMode",
  "copyModeSearch",
];

/** 関数を割り当てたキーの場所 */
export interface KeybindLocation {
  table: KeybindTable;
  key: string;
}

function customRefOf(entry: unknown): CustomBindingRef | null {
  const target =
    typeof entry === "object" && entry !== null && "target" in entry
      ? (entry as { target: unknown }).target
      : entry;
  if (typeof target !== "object" || target === null) return null;
  const ref = target as Partial<CustomBindingRef>;
  return ref.kind === "custom" && typeof ref.id === "string" ? (ref as CustomBindingRef) : null;
}

function tableOf(keybindings: KeybindingsConfig, table: KeybindTable): Record<string, unknown> {
  return (keybindings[table] ?? {}) as Record<string, unknown>;
}

/** 関数`id`を割り当てたキーの場所。割り当てていなければnull */
export function keybindLocationOf(
  keybindings: KeybindingsConfig,
  id: string,
): KeybindLocation | null {
  for (const table of KEYBIND_TABLES) {
    for (const [key, entry] of Object.entries(tableOf(keybindings, table))) {
      if (customRefOf(entry)?.id === id) return { table, key };
    }
  }
  return null;
}

/** キーの場所`location`に割り当てた関数のid。関数でなければnull */
export function keybindHandlerAt(
  keybindings: KeybindingsConfig,
  location: KeybindLocation,
): string | null {
  if (!KEYBIND_TABLES.includes(location.table)) return null;
  const table = tableOf(keybindings, location.table);
  if (!Object.hasOwn(table, location.key)) return null;
  return customRefOf(table[location.key])?.id ?? null;
}

// ---- サーバー側 ----

function fields(params: unknown): Record<string, unknown> {
  return typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {};
}

function isKind(value: unknown): value is ComponentKind {
  return value === "statusBar" || value === "sidebarToolbar";
}

/** ウィンドウごとに、GUIから届いた最後の状況 */
interface WindowContext {
  ctx: StatusBarContext;
  homeDir: string;
}

/** 部品の評価器1つ（ステータスバーかツールバー）と、作り直しても引き継ぐGUIの状況 */
interface ServerComponent {
  evaluator: ComponentEvaluator | null;
  windows: Map<string, WindowContext>;
  hidden: boolean;
}

export interface ServerConfigOptions {
  /** サーバーの今の解決結果 */
  resolved(): ResolvedConfig;
  /** 頼み先のGUIを呼ぶ。GUIが居なければ`GuiUnavailableError` */
  gui: RemoteCall;
  log(message: string): void;
}

export interface ServerConfig {
  /** GUIから呼ばれる`config.*` */
  handlers: Record<string, (params: unknown) => unknown>;
  /**
   * 設定を解き直した。部品の評価器を作り直し、GUIから届いていた状況で評価し直す。
   * intervalのタイマーを持つので、解き直した結果を使うと決めてから呼ぶ
   */
  rebuild(): void;
  dispose(): void;
}

export function createServerConfig(options: ServerConfigOptions): ServerConfig {
  const components: Record<ComponentKind, ServerComponent> = {
    statusBar: { evaluator: null, windows: new Map(), hidden: false },
    sidebarToolbar: { evaluator: null, windows: new Map(), hidden: false },
  };

  function send(kind: ComponentKind, windowId: string, values: Record<string, StatusBarValue>) {
    options.gui(GUI_COMPONENT_VALUES, { kind, windowId, values }).catch((err: unknown) => {
      // GUIが居ない間の値は捨てる。繋いだGUIは`resend`で取り直す
      if (err instanceof GuiUnavailableError) return;
      options.log(`${GUI_COMPONENT_VALUES}: ${err instanceof Error ? err.message : String(err)}`);
    });
  }

  function evaluatorOptions(kind: ComponentKind): CreateStatusBarOptions {
    const component = components[kind];
    return {
      send: (windowId, values) => send(kind, windowId, values),
      homeDirOf: (ctx) => component.windows.get(ctx.windowId)?.homeDir ?? "",
      hidden: component.hidden,
    };
  }

  function rebuild(): void {
    const config = options.resolved();
    for (const kind of ["statusBar", "sidebarToolbar"] as const) {
      const component = components[kind];
      component.evaluator?.dispose();
      const opts = evaluatorOptions(kind);
      component.evaluator =
        kind === "statusBar"
          ? createStatusBar(config.statusBar, config.niwa, opts)
          : createSidebarToolbar(config.sidebarToolbar, config.niwa, opts);
      for (const [windowId, { ctx }] of component.windows) {
        component.evaluator.update(windowId, ctx);
      }
    }
  }

  /** 部品の呼び出しの持ち主。評価器がまだ無ければnull */
  function componentOf(params: unknown): ServerComponent {
    const kind = fields(params)["kind"];
    if (!isKind(kind)) throw new Error(`unknown component kind: ${String(kind)}`);
    return components[kind];
  }

  const config = () => options.resolved();
  const p = fields;

  const handlers: Record<string, (params: unknown) => unknown> = {
    [CONFIG_METHODS.keybindRun]: async (params) => {
      const location = p(params) as unknown as KeybindLocation;
      const resolved = config();
      const id = keybindHandlerAt(resolved.keybindings, location);
      if (id === null) {
        throw new Error(
          `no keybinding handler at ${location.table} ${JSON.stringify(location.key)}`,
        );
      }
      await resolved.runKeybindHandler(id);
      return null;
    },
    [CONFIG_METHODS.hoverButtonsActive]: (params) =>
      config().hoverButtonsHandle.activeIdsByTab(p(params)["contexts"] as HoverButtonContext[]),
    [CONFIG_METHODS.hoverButtonsBuild]: (params) =>
      config().hoverButtonsHandle.build(
        p(params)["ctx"] as HoverButtonContext,
        p(params)["buttonId"] as string,
      ),
    [CONFIG_METHODS.hoverButtonsRun]: async (params) => {
      const { tabId, buttonId, entryId } = p(params);
      await config().hoverButtonsHandle.run(tabId as string, buttonId as string, entryId as string);
      return null;
    },
    [CONFIG_METHODS.customViewRun]: (params) => {
      const { viewId, name, payload } = p(params);
      return config().customViewHandlers.run(viewId as string, name as string, payload);
    },
    [CONFIG_METHODS.selectionMenuBuild]: (params) =>
      config().selectionMenu.build(p(params)["selection"] as SelectionMenuContext),
    [CONFIG_METHODS.selectionMenuRun]: async (params) => {
      await config().selectionMenu.run(p(params)["id"] as string);
      return null;
    },
    [CONFIG_METHODS.commandTemplatePrepare]: (params) =>
      config().commandTemplates.prepare(
        p(params)["id"] as string,
        p(params)["ctx"] as CommandTemplateContext,
      ),
    [CONFIG_METHODS.commandTemplateSubmit]: (params) =>
      config().commandTemplates.submit(
        p(params)["id"] as string,
        p(params)["values"] as Record<string, string>,
      ),
    [CONFIG_METHODS.linkOpen]: async (params) => {
      const event = p(params)["event"] as NiwaLinkEvent;
      const resolved = config();
      if (resolved.linkHandler) await resolved.linkHandler(event);
      else resolved.runDefaultOpenLink(event);
      return null;
    },
    [CONFIG_METHODS.componentUpdate]: (params) => {
      const component = componentOf(params);
      const windowId = p(params)["windowId"] as string;
      const ctx = p(params)["ctx"] as StatusBarContext;
      const homeDir = p(params)["homeDir"] as string;
      const known = component.windows.get(windowId);
      const homeChanged = known !== undefined && known.homeDir !== homeDir;
      const ctxChanged = known === undefined || JSON.stringify(known.ctx) !== JSON.stringify(ctx);
      component.windows.set(windowId, { ctx, homeDir });
      component.evaluator?.update(windowId, ctx);
      // 状況が同じなら評価器は評価し直さないので、ホームだけ変わったときは明示して評価し直す
      if (homeChanged && !ctxChanged) component.evaluator?.refresh();
      return null;
    },
    [CONFIG_METHODS.componentResend]: (params) => {
      componentOf(params).evaluator?.resend(p(params)["windowId"] as string);
      return null;
    },
    [CONFIG_METHODS.componentForget]: (params) => {
      const component = componentOf(params);
      const windowId = p(params)["windowId"] as string;
      component.windows.delete(windowId);
      component.evaluator?.forget(windowId);
      return null;
    },
    [CONFIG_METHODS.componentRefresh]: (params) => {
      const itemId = p(params)["itemId"];
      return (
        componentOf(params).evaluator?.refresh(typeof itemId === "string" ? itemId : undefined) ??
        false
      );
    },
    [CONFIG_METHODS.componentSetHidden]: (params) => {
      const component = componentOf(params);
      component.hidden = p(params)["hidden"] === true;
      component.evaluator?.setHidden(component.hidden);
      return null;
    },
    [CONFIG_METHODS.componentRun]: async (params) => {
      const { windowId, itemId } = p(params);
      await componentOf(params).evaluator?.run(windowId as string, itemId as string);
      return null;
    },
  };

  return {
    handlers,
    rebuild,
    dispose() {
      for (const component of Object.values(components)) {
        component.evaluator?.dispose();
        component.evaluator = null;
      }
    },
  };
}

// ---- GUI側 ----

/** GUIの解決結果のうち、関数を呼ぶ口をサーバーへ頼むものへ差し替えた形 */
export type RemoteHandles = Pick<
  ResolvedConfig,
  | "runKeybindHandler"
  | "hoverButtonsHandle"
  | "customViewHandlers"
  | "selectionMenu"
  | "commandTemplates"
  | "linkHandler"
  | "bellHandler"
>;

export interface RemoteHandlesOptions {
  /** 帯を張るボタンの答えが届いた。描き直して`activeIdsByTab`を引き直させる */
  onHoverButtonsAnswered(): void;
  log(message: string): void;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * GUI側: GUIの解決結果`local`の関数を呼ぶ口を、サーバーへ頼むものへ差し替える。関数を除いた定義
 * （`resolved()`・`has()`・キーの表）はGUIが評価したものを使う
 */
export function remoteHandlesOf(
  local: ResolvedConfig,
  call: RemoteCall,
  options: RemoteHandlesOptions,
): RemoteHandles {
  const ask = <T>(method: string, params: unknown) => call(method, params) as Promise<T>;

  // showの答えはサーバーから非同期に届くので、届くまでは前に届いた答え（無ければ帯なし）で描く
  const active = new Map<string, { key: string; ids: string[] }>();
  const asking = new Set<string>();
  const hoverButtonsHandle: HoverButtonsHandle = {
    resolved: () => local.hoverButtonsHandle.resolved(),
    activeIdsByTab(contexts) {
      const stale = contexts.filter((ctx) => {
        const key = JSON.stringify(ctx);
        return active.get(ctx.tabId)?.key !== key && !asking.has(key);
      });
      if (stale.length > 0) {
        const keys = stale.map((ctx) => JSON.stringify(ctx));
        for (const key of keys) asking.add(key);
        ask<Record<string, string[]>>(CONFIG_METHODS.hoverButtonsActive, { contexts: stale })
          .then(
            (answer) => {
              stale.forEach((ctx, i) => {
                active.set(ctx.tabId, { key: keys[i]!, ids: answer[ctx.tabId] ?? [] });
              });
              options.onHoverButtonsAnswered();
            },
            (err: unknown) => options.log(`hoverButtons.show: ${errorMessage(err)}`),
          )
          .finally(() => {
            for (const key of keys) asking.delete(key);
          });
      }
      return Object.fromEntries(
        contexts.map((ctx) => [ctx.tabId, active.get(ctx.tabId)?.ids ?? []]),
      );
    },
    build: (ctx, buttonId) =>
      ask<HoverButtonEntry[]>(CONFIG_METHODS.hoverButtonsBuild, { ctx, buttonId }),
    run: async (tabId, buttonId, entryId) => {
      await call(CONFIG_METHODS.hoverButtonsRun, { tabId, buttonId, entryId });
    },
  };

  const customViewHandlers: CustomViewHandlersHandle = {
    async run(viewId, name, payload) {
      try {
        return await ask<CustomViewCallResult>(CONFIG_METHODS.customViewRun, {
          viewId,
          name,
          payload: payload ?? null,
        });
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
    },
  };

  const selectionMenu: SelectionMenuHandle = {
    build: (selection) =>
      ask<SelectionMenuEntry[]>(CONFIG_METHODS.selectionMenuBuild, { selection }),
    run: async (id) => {
      await call(CONFIG_METHODS.selectionMenuRun, { id });
    },
  };

  const commandTemplates: CommandTemplatesHandle = {
    resolved: () => local.commandTemplates.resolved(),
    has: (id) => local.commandTemplates.has(id),
    prepare: (id, ctx) =>
      ask<PreparedCommandTemplate | null>(CONFIG_METHODS.commandTemplatePrepare, { id, ctx }),
    submit: (id, values) =>
      ask<CommandTemplateSubmitResult>(CONFIG_METHODS.commandTemplateSubmit, { id, values }),
  };

  return {
    async runKeybindHandler(id) {
      const location = keybindLocationOf(local.keybindings, id);
      if (location === null) throw new Error(`unknown keybinding handler: ${id}`);
      await call(CONFIG_METHODS.keybindRun, location);
    },
    hoverButtonsHandle,
    customViewHandlers,
    selectionMenu,
    commandTemplates,
    // 既定の処理か設定のハンドラかはサーバーが決めるので、GUIは常にサーバーへ渡す
    linkHandler: async (event) => {
      await call(CONFIG_METHODS.linkOpen, { event });
    },
    // ベルはサーバーの端末が鳴らし、サーバーが処理する
    bellHandler: null,
  };
}

export interface RemoteComponentOptions {
  kind: ComponentKind;
  /** 部品のid。`refresh(itemId)`が知っているidか答えるのに使う */
  itemIds: readonly string[];
  homeDirOf(ctx: StatusBarContext): string;
  /** 作った時点でユーザーがバーを隠しているか */
  hidden: boolean;
}

/**
 * GUI側: サーバーで評価する部品の評価器。値はサーバーから`gui.component.values`で届くので、
 * 受け取ったものを使う側の`send`へ渡すのはGUIの受け口（呼ぶ側）の役目
 */
export function remoteComponentEvaluator(
  call: RemoteCall,
  options: RemoteComponentOptions,
  log: (message: string) => void,
): ComponentEvaluator {
  const { kind } = options;
  /** ウィンドウごとの、最後に送った状況とホーム */
  const sent = new Map<string, { ctx: StatusBarContext; key: string }>();
  const tell = (method: string, params: object) => {
    call(method, { kind, ...params }).catch((err: unknown) => {
      log(`${method}: ${errorMessage(err)}`);
    });
  };
  const update = (windowId: string, ctx: StatusBarContext, force: boolean) => {
    const homeDir = options.homeDirOf(ctx);
    const key = JSON.stringify([ctx, homeDir]);
    if (!force && sent.get(windowId)?.key === key) return;
    sent.set(windowId, { ctx, key });
    tell(CONFIG_METHODS.componentUpdate, { windowId, ctx, homeDir });
  };
  tell(CONFIG_METHODS.componentSetHidden, { hidden: options.hidden });
  return {
    update(windowId, ctx) {
      const first = !sent.has(windowId);
      update(windowId, ctx, false);
      // 評価済みの値は、状況が変わらなければ送り直されないので取り直す
      if (first) tell(CONFIG_METHODS.componentResend, { windowId });
    },
    resend: (windowId) => tell(CONFIG_METHODS.componentResend, { windowId }),
    forget(windowId) {
      sent.delete(windowId);
      tell(CONFIG_METHODS.componentForget, { windowId });
    },
    refresh(itemId) {
      if (itemId !== undefined && !options.itemIds.includes(itemId)) return false;
      // ホームの答えが後から変わったときにも呼ばれるので、状況を送り直してから評価し直させる
      for (const [windowId, { ctx }] of sent) update(windowId, ctx, false);
      tell(CONFIG_METHODS.componentRefresh, { itemId: itemId ?? null });
      return true;
    },
    setHidden: (hidden) => tell(CONFIG_METHODS.componentSetHidden, { hidden }),
    run: async (windowId, itemId) => {
      await call(CONFIG_METHODS.componentRun, { kind, windowId, itemId });
    },
    // 評価器はサーバーが持つ。GUIの設定の読み直しでは止めない
    dispose: () => {},
  };
}

/** GUI側: `gui.component.values`を読む。形が違えばnull */
export function componentValuesOf(params: unknown): {
  kind: ComponentKind;
  windowId: string;
  values: Record<string, StatusBarValue>;
} | null {
  const { kind, windowId, values } = fields(params);
  if (!isKind(kind) || typeof windowId !== "string") return null;
  if (typeof values !== "object" || values === null) return null;
  return { kind, windowId, values: values as Record<string, StatusBarValue> };
}
