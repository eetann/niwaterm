// niwa.keybindに渡す関数ハンドラの実行基盤（@niwaterm/configのNiwaインターフェースの実装）。
// niwa.keybind/niwa.prefix/niwa.unbindは「登録」のみ行い、実際の操作はしない
// （configファイル実行時に1回だけ呼ばれる）。niwa.tile/tab/popup/board/workspace/clipboardは
// 「実行」で、呼ばれた時点のworkspaceManagerの実際の状態を操作・参照する
// （キーバインドの関数ハンドラが実際に押された時に呼ばれるため、登録時とは別タイミング）。

import type {
  BindingEntry,
  BindingTarget,
  CopyModeAction,
  CopyModeBindingEntry,
  CopyModeSearchAction,
  CustomBindingRef,
  DetailedBinding,
  KeyBindingString,
  CopyModeKeybindOptions,
  KeybindAction,
  KeybindHandler,
  KeybindOptions,
  KeybindingsConfig,
  LinkOpenTarget,
  Niwa,
  NiwaBellEvent,
  NiwaBellHandler,
  NiwaLinkEvent,
  NiwaLinkHandler,
  NiwaNotifyOptions,
  SecondKeyString,
  ShellProfile,
} from "@niwaterm/config";
import { createNiwaUi, type NiwaUiHost } from "./niwa-ui";
import { BELL_TAB_VAR } from "./board";
import { buildListTree } from "./list-tree";
import { isBrowserTabUrl } from "./open-link";
import { resolveShellProfileCommand } from "./shell-profiles";
import { tmuxKeysToBytes } from "./tmux-keys";
import type { WorkspaceManager } from "./workspace-manager";

/** niwa.shell.runの実行条件 */
export interface ShellRunOptions {
  shell?: string;
  cwd?: string;
  env?: Record<string, string>;
}

export interface ShellRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface CreateNiwaApiDeps {
  /** OSのクリップボード */
  clipboard: { read(): Promise<string>; write(text: string): void };
  /** PTYを使わずにシェルのコマンドを1回実行する */
  runShell: (command: string, opts: ShellRunOptions) => Promise<ShellRunResult>;
  /** 現在時刻（エポックからのミリ秒） */
  now: () => number;
  /** 操作・参照するモデル。nullならモデルを触る関数は投げる（GUIがサーバーのクライアントのとき） */
  workspaceManager: WorkspaceManager | null;
  /** ホットリロードでの変化を反映するため、呼び出し毎に評価する */
  getShellProfiles: () => ShellProfile[];
  /**
   * niwa.shell.runで実行するコマンドへ自動で環境変数として渡す、niwaterm CLIの接続先情報
   * （NIWATERM_SOCKET/NIWATERM_BRIDGE_PORT）。ipc-server.tsがniwa-api.tsに依存しているため
   * ここでは直接importできず、呼び出し元（config.ts）から注入する。tab.new/tab.respawn/
   * popup.open相当のPTY起動では自動付与済みだが、shell.runはPTYを使わないため同様に必要
   * （詳細: .mywork/work-logs/2026-08-22-tab-respawn-command-non-login-shell-path-issue.md）
   */
  getShellRunEnv: () => Record<string, string>;
  /**
   * shell.default（config.tsのshell設定）を返す。resolveShellProfileCommandは
   * shellProfile未指定時にcommand: undefinedを返すだけで、defaultShellへのフォールバックは
   * 責務外（tab.new/tab.respawnはworkspaceManager.newTab/respawnTab内部でこのフォールバックの
   * 恩恵を受けているが、shell.runはPTYを経由しないため自前で行う必要がある）
   */
  getDefaultShell: () => string | undefined;
  /**
   * OSのデスクトップ通知を出す。packages/core/はアプリの実装に依存しない設計のため
   * （テストでモックしやすくするため）、実体は呼び出し元が注入する
   */
  sendNotification: (opts: NiwaNotifyOptions) => void;
  /**
   * 設定ファイルを再読み込みする実体。index.tsのhandleConfigFileChanged
   * （ファイル監視での自動リロードと同じ処理）を注入する
   */
  reloadConfig: () => Promise<void>;
  /**
   * URLをOS既定のブラウザで開く。sendNotificationと同じく実体は呼び出し元が注入する
   */
  openLinkExternal: (url: string) => void;
  /** link.openの解決済みの値。ホットリロードでの変化を反映するため、呼び出し毎に評価する */
  getLinkOpen: () => LinkOpenTarget;
  /**
   * commandTemplatesのテンプレートを入力モーダルで開く実体。テンプレートの解決はniwa APIを作った後
   * （config.ts）、モーダルを出すwebviewはindex.tsが持つため、どちらも呼び出し元から注入する。
   * 省略時は常にfalse（該当なし）
   */
  openCommandTemplate?: (id: string) => boolean;
  /** niwa.uiのダイアログ・トーストを出す実体。省略時（テストなど）は何も出さない */
  ui?: NiwaUiHost;
}

/** niwa.tile.resizeのamount省略時のratio増減幅 */
export const DEFAULT_RESIZE_AMOUNT = 0.05;

/**
 * 同じタブのベルで通知を出し直す最短間隔。BEL文字を短時間に何度も出すプログラムがあるため、
 * マークと違って通知は間引かないと積み上がって他の通知を押し流してしまう
 */
export const BELL_NOTIFY_INTERVAL_MS = 5000;

/**
 * 既定の処理がベルを捨てるagent_statusの値。エージェントは作業の途中経過でもBELを出すため
 * （Claude Codeは長いコマンドが一定時間を超えた時点で鳴らす）、そのまま扱うと「まだ働いている
 * 最中」のマークと通知が積もる。手が要る場面はagent_statusがblocked/idleへ変わり、
 * サイドバーのバッジで分かる。
 * 詳細: docs/known-issues/claude-code-rings-bell-while-still-working.md
 */
const AGENT_WORKING_STATUS = "working";

export interface NiwaApiHandle {
  niwa: Niwa;
  /** configファイル実行後に呼び出し、niwa.prefix/keybindで登録された内容を取り出す */
  extractKeybindingsConfig(): KeybindingsConfig;
  /** custom BindingTargetのidを受け取り、対応する関数ハンドラを実行する（RPC経由でbun側から呼ばれる） */
  runHandler(id: string): Promise<void>;
  /** configファイル実行後に呼び出し、niwa.on("bell")で登録されたハンドラを取り出す。未登録はnull */
  extractBellHandler(): NiwaBellHandler | null;
  /** niwa.bell.defaultと同じ既定の処理。ユーザーがハンドラを登録していない場合の処理として呼ぶ */
  runDefaultBell(event: NiwaBellEvent): void;
  /** configファイル実行後に呼び出し、niwa.on("open-link")で登録されたハンドラを取り出す。未登録はnull */
  extractLinkHandler(): NiwaLinkHandler | null;
  /** niwa.link.defaultと同じ既定の処理。ユーザーがハンドラを登録していない場合の処理として呼ぶ */
  runDefaultOpenLink(event: NiwaLinkEvent): void;
}

/** `niwa`のオブジェクトか（設定VMへ渡すときに`{ $niwa: true }`の目印にする） */
export function isNiwa(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v["keybind"] === "function" &&
    typeof v["prefix"] === "function" &&
    typeof v["tab"] === "object"
  );
}

function isCopyModeOptions<T extends { mode?: string }>(
  opts: T | undefined,
): opts is T & Pick<CopyModeKeybindOptions, "mode"> {
  return opts?.mode === "copy" || opts?.mode === "copy-search";
}

export function createNiwaApi(deps: CreateNiwaApiDeps): NiwaApiHandle {
  /** モデルを触るniwa.*の関数が呼ぶ。モデルが無い（GUIがサーバーのクライアントのとき）なら投げる */
  function workspaceManager(): WorkspaceManager {
    if (deps.workspaceManager === null) {
      throw new Error("この操作はGUIがサーバーへ繋いでいる間はまだ使えません");
    }
    return deps.workspaceManager;
  }

  let prefixBinding: KeyBindingString | undefined;
  let repeatTimeoutMs: number | undefined;
  const bindings = new Map<SecondKeyString, BindingEntry>();
  const direct = new Map<KeyBindingString, BindingEntry>();
  const copyMode = new Map<string, CopyModeBindingEntry<CopyModeAction>>();
  const copyModeSearch = new Map<string, CopyModeBindingEntry<CopyModeSearchAction>>();
  const handlerRegistry = new Map<string, KeybindHandler>();
  let handlerIdCounter = 0;
  let bellHandler: NiwaBellHandler | null = null;
  let linkHandler: NiwaLinkHandler | null = null;
  // タブごとの、既定の処理で最後に通知を出した時刻
  const lastBellNotifiedAt = new Map<string, number>();

  /** repeat・descriptionのどちらも無いバインドはプレーンなBindingTargetのまま保つ */
  function toBindingEntry(target: BindingTarget, opts: KeybindOptions | undefined): BindingEntry {
    if (!opts?.repeat && opts?.description === undefined) return target;
    const entry: DetailedBinding = { target };
    if (opts.repeat) entry.repeat = true;
    if (opts.description !== undefined) entry.description = opts.description;
    return entry;
  }

  function toBindingTarget<A extends string>(action: A | KeybindHandler): A | CustomBindingRef {
    if (typeof action !== "function") return action;
    const id = `handler-${handlerIdCounter++}`;
    handlerRegistry.set(id, action);
    return { kind: "custom", id };
  }

  function toCopyModeEntry<A extends string>(
    target: A | CustomBindingRef,
    description: string | undefined,
  ): CopyModeBindingEntry<A> {
    return description === undefined ? target : { target, description };
  }

  function focusedTileCwd(tileId: string): string | undefined {
    const activeTabId = workspaceManager().getActiveTabId(tileId);
    if (!activeTabId) return undefined;
    const result = workspaceManager().getTabVar(activeTabId, "cwd");
    return result.found ? result.value : undefined;
  }

  const niwa: Niwa = {
    prefix(binding) {
      prefixBinding = binding;
    },
    repeatTimeout(ms) {
      repeatTimeoutMs = ms;
    },
    keybind(
      key: string,
      action: KeybindAction | CopyModeAction | CopyModeSearchAction | KeybindHandler,
      opts?: KeybindOptions | CopyModeKeybindOptions,
    ) {
      if (isCopyModeOptions(opts)) {
        if (opts.mode === "copy") {
          const target = toBindingTarget(action as CopyModeAction | KeybindHandler);
          copyMode.set(key, toCopyModeEntry(target, opts.description));
        } else {
          const target = toBindingTarget(action as CopyModeSearchAction | KeybindHandler);
          copyModeSearch.set(key, toCopyModeEntry(target, opts.description));
        }
        return;
      }
      const target = toBindingTarget(action as KeybindAction | KeybindHandler);
      const entry = toBindingEntry(target, opts);
      if (opts?.noPrefix) {
        direct.set(key as KeyBindingString, entry);
      } else {
        bindings.set(key, entry);
      }
    },
    on(event, handler) {
      if (event === "bell") bellHandler = handler as NiwaBellHandler;
      if (event === "open-link") linkHandler = handler as NiwaLinkHandler;
    },
    unbind(key, opts) {
      if (isCopyModeOptions(opts)) {
        (opts.mode === "copy" ? copyMode : copyModeSearch).delete(key);
      } else if (opts !== undefined && "noPrefix" in opts && opts.noPrefix) {
        direct.delete(key as KeyBindingString);
      } else {
        bindings.delete(key);
      }
    },
    sleep(ms) {
      return new Promise((resolve) => setTimeout(resolve, ms));
    },
    notify(opts) {
      deps.sendNotification(opts);
    },
    reloadConfig() {
      return deps.reloadConfig();
    },
    list() {
      return buildListTree(workspaceManager().listWorkspaces());
    },
    tile: {
      // getFocusedTileIdはアクティブワークスペースがBoard 0個のときnullを返す。
      // その場合タイルを主語にした操作は成立しないため、各APIの「対象なし」の戻り値で返す
      current() {
        const tileId = workspaceManager().getFocusedTileId();
        if (tileId === null) return null;
        return { id: tileId, cwd: focusedTileCwd(tileId) };
      },
      split(opts) {
        const tileId = workspaceManager().getFocusedTileId();
        if (tileId === null) return null;
        return workspaceManager().splitTile(tileId, opts.orientation, opts.ratio, opts.cwd);
      },
      focus(direction) {
        workspaceManager().focusDirection(direction);
      },
      resize(opts) {
        const tileId = workspaceManager().getFocusedTileId();
        if (tileId === null) return false;
        return workspaceManager().resizeTileInDirection(
          tileId,
          opts.direction,
          opts.amount ?? DEFAULT_RESIZE_AMOUNT,
        );
      },
      zoom() {
        const tileId = workspaceManager().getFocusedTileId();
        if (tileId === null) return false;
        return workspaceManager().toggleZoomTile(tileId) ?? false;
      },
      close() {
        const tileId = workspaceManager().getFocusedTileId();
        if (tileId === null) return;
        const activeTabId = workspaceManager().getActiveTabId(tileId);
        if (activeTabId) workspaceManager().closeTab(tileId, activeTabId);
      },
    },
    tab: {
      current() {
        const tileId = workspaceManager().getFocusedTileId();
        if (tileId === null) return null;
        const tabId = workspaceManager().getActiveTabId(tileId);
        return tabId ? { tabId } : null;
      },
      create(opts) {
        const tileId = opts?.tileId ?? workspaceManager().getFocusedTileId();
        if (tileId === null) return null;
        if (opts?.url !== undefined) {
          const tabId = workspaceManager().newBrowserTab(tileId, opts.url);
          return tabId ? { tabId } : null;
        }
        const resolved = resolveShellProfileCommand(deps.getShellProfiles(), opts?.shellProfile);
        if (!resolved.ok) {
          console.log(`[bun] niwa.tab.create: ${resolved.error}`);
          return null;
        }
        const tabId = workspaceManager().newTab(tileId, resolved.command, opts?.cwd);
        return tabId ? { tabId } : null;
      },
      respawn(tabId, opts) {
        const resolved = resolveShellProfileCommand(deps.getShellProfiles(), opts?.shellProfile);
        if (!resolved.ok) {
          console.log(`[bun] niwa.tab.respawn: ${resolved.error}`);
          return false;
        }
        return workspaceManager().respawnTab(tabId, resolved.command, opts?.cwd, opts?.command);
      },
      sendKeys(tabId, ...keys) {
        workspaceManager().handleInput(tabId, tmuxKeysToBytes(keys));
      },
      show(tabId) {
        return workspaceManager().showTab(tabId);
      },
      var: {
        get(tabId, key) {
          const result = workspaceManager().getTabVar(tabId, key);
          return result.found ? result.value : undefined;
        },
        set(tabId, key, value) {
          workspaceManager().setTabVar(tabId, key, value);
        },
        find(key, value) {
          return workspaceManager().findTabsByVar(key, value);
        },
      },
    },
    popup: {
      open(opts) {
        const tabId = workspaceManager().openPopup(opts);
        return tabId ? { tabId } : null;
      },
      run(command, opts) {
        const tabId = workspaceManager().openPopup({ ...opts, command, captureStdout: true });
        if (!tabId) return Promise.resolve(null);
        // openPopupと同期的に（間にawaitを挟まず）waitForPopupCloseを呼ぶ必要があるため、
        // このメソッドはasyncにしない。待機中にアクティブワークスペースが切り替わっても
        // 開いた時点のポップアップを見続けるための約束（詳細: workspace-manager.ts）
        return workspaceManager()
          .waitForPopupClose()
          .then((output) => output ?? "");
      },
    },
    board: {
      create(cwd) {
        return workspaceManager().newBoard(workspaceManager().getActiveWorkspaceId(), cwd);
      },
      move(boardId, index) {
        return workspaceManager().moveBoard(boardId, index);
      },
      moveToWorkspace(boardId, workspaceId, index) {
        return workspaceManager().moveBoardToWorkspace(boardId, workspaceId, index).ok;
      },
    },
    workspace: {
      create(cwd) {
        return workspaceManager().newWorkspace(cwd);
      },
      switch(workspaceId) {
        return workspaceManager().switchWorkspace(workspaceId);
      },
      move(workspaceId, index) {
        return workspaceManager().moveWorkspace(workspaceId, index);
      },
      swap(workspaceIdA, workspaceIdB) {
        return workspaceManager().swapWorkspaces(workspaceIdA, workspaceIdB);
      },
      list() {
        return workspaceManager()
          .listWorkspaces()
          .map((entry) => ({ id: entry.workspaceId, name: entry.name, active: entry.active }));
      },
      current() {
        return workspaceManager().getActiveWorkspaceId();
      },
    },
    clipboard: {
      write(text) {
        deps.clipboard.write(text);
      },
      read() {
        return deps.clipboard.read();
      },
    },
    bell: {
      default(event) {
        defaultBell(event);
      },
      mark(tabId) {
        markBell(tabId);
      },
      clear(tabId) {
        workspaceManager().clearBell(tabId);
      },
    },
    link: {
      default(event) {
        defaultOpenLink(event);
      },
      openExternal(url) {
        deps.openLinkExternal(url);
      },
    },
    commandTemplate: {
      open(id) {
        return deps.openCommandTemplate?.(id) ?? false;
      },
    },
    ui: createNiwaUi(deps.ui, (message) => console.log(`[bun] ${message}`)),
    shell: {
      run(command, opts) {
        const resolved = resolveShellProfileCommand(deps.getShellProfiles(), opts?.shellProfile);
        if (!resolved.ok) {
          console.log(`[bun] niwa.shell.run: ${resolved.error}`);
          return Promise.resolve({ exitCode: 1, stdout: "", stderr: resolved.error });
        }
        return deps.runShell(command, {
          shell: resolved.command ?? deps.getDefaultShell(),
          cwd: opts?.cwd,
          env: { ...deps.getShellRunEnv(), ...opts?.env },
        });
      },
    },
  };

  function markBell(tabId: string): void {
    workspaceManager().setTabVar(tabId, BELL_TAB_VAR, "1");
  }

  /**
   * ベルの既定の処理。マークは画面に出ていないタブの目印なので常に付ける（表示中のタブのマークは
   * 次の描画で消える）。通知は今まさに見ているタブ以外で鳴った時に出す（別Board・別ワークスペース・
   * 非アクティブタブ・ウィンドウが後ろ、のいずれも画面を見ているだけでは気づけないため）。
   * 作業中のエージェントが鳴らしたベルだけは丸ごと捨てる（AGENT_WORKING_STATUS参照）
   */
  function defaultBell(event: NiwaBellEvent): void {
    if (event.agentStatus === AGENT_WORKING_STATUS) return;
    markBell(event.tabId);
    if (event.windowFocused && event.visible) return;
    const now = deps.now();
    const last = lastBellNotifiedAt.get(event.tabId);
    if (last !== undefined && now - last < BELL_NOTIFY_INTERVAL_MS) return;
    lastBellNotifiedAt.set(event.tabId, now);
    deps.sendNotification({
      title: "ベル",
      body: event.tabName ?? undefined,
      tabId: event.tabId,
    });
  }

  function extractBellHandler(): NiwaBellHandler | null {
    return bellHandler;
  }

  /**
   * リンクの既定の処理。link.openがbrowser-tabなら、クリックされたタブと同じタイルへ
   * ブラウザタブを足す（別タイルへ出すと見ていたターミナルの場所が変わってしまうため）。
   * mailto:等ブラウザタブで扱えないURLは設定に関わらず外部で開く
   */
  function defaultOpenLink(event: NiwaLinkEvent): void {
    if (deps.getLinkOpen() === "browser-tab" && isBrowserTabUrl(event.url)) {
      if (workspaceManager().newBrowserTab(event.tileId, event.url) !== null) return;
      // タイルが見つからない場合（閉じた直後等）は開けないままにせず外部で開く
    }
    deps.openLinkExternal(event.url);
  }

  function extractLinkHandler(): NiwaLinkHandler | null {
    return linkHandler;
  }

  function extractKeybindingsConfig(): KeybindingsConfig {
    return {
      prefix: prefixBinding,
      bindings: Object.fromEntries(bindings),
      direct: Object.fromEntries(direct),
      repeatTimeoutMs,
      copyMode: Object.fromEntries(copyMode),
      copyModeSearch: Object.fromEntries(copyModeSearch),
    };
  }

  async function runHandler(id: string): Promise<void> {
    const handler = handlerRegistry.get(id);
    if (!handler) {
      console.log(`[bun] unknown keybind handler id: ${id}`);
      return;
    }
    await handler(niwa);
  }

  return {
    niwa,
    extractKeybindingsConfig,
    runHandler,
    extractBellHandler,
    runDefaultBell: defaultBell,
    extractLinkHandler,
    runDefaultOpenLink: defaultOpenLink,
  };
}
