// 設定の関数が呼ぶ`niwa.*`（niwa-api.ts）のうち、GUIにしか無い機能（クリップボード・URLを開く・コマンド
// テンプレートの入力モーダル・`niwa.ui`のダイアログとトースト・ウィンドウのフォーカス）。サーバーは
// これらを持たないので、attach中のGUIへ制御チャネルの呼び出しで回す。呼ぶ側（サーバー）と答える側（GUI）の
// 名前と形をここで揃える。
//
// ダイアログは開いている間も中身を差し替えるので、開く・差し替える・閉じるをサーバーからGUIへ呼び、
// 入力の変化はGUIからサーバーへ`ui.dialog.change`で返す。開く呼び出しの答えがダイアログの結果になる。

import type {
  NiwaNotifyOptions,
  NiwaUiDialogResult,
  UiElement,
  UiFormValues,
} from "@niwaterm/config";
import { GUI_METHODS, type GuiCall } from "./gui-features";
import { GuiUnavailableError, type MaybePromise } from "./ipc-handler";
import type { CreateNiwaApiDeps } from "./niwa-api";
import type {
  NiwaUiConfirmRequest,
  NiwaUiDialogControl,
  NiwaUiDialogKind,
  NiwaUiHost,
  NiwaUiInputRequest,
  NiwaUiSelectRequest,
  NiwaUiToastRequest,
} from "./niwa-ui";
import type { WindowId } from "./window-manager";

/** GUIが答える、`niwa.*`のためのGUIの機能 */
export interface GuiNiwaFeatures {
  clipboard: CreateNiwaApiDeps["clipboard"];
  openLinkExternal(url: string): void;
  /** コマンドテンプレートの入力モーダルを開く（テンプレートがあるかはサーバーが確かめてから呼ぶ） */
  openCommandTemplate(id: string): void;
  ui: NiwaUiHost;
  /** OSのウィンドウが前面にあるか（ベルのイベントの`windowFocused`） */
  isWindowFocused(windowId: WindowId): MaybePromise<boolean>;
}

/** サーバーがGUIへ回す呼び出しの名前 */
export const GUI_NIWA_METHODS = {
  clipboardRead: "gui.clipboard.read",
  clipboardWrite: "gui.clipboard.write",
  openUrl: "gui.openUrl",
  commandTemplate: "gui.commandTemplate.open",
  uiSelect: "gui.ui.select",
  uiInput: "gui.ui.input",
  uiConfirm: "gui.ui.confirm",
  uiToast: "gui.ui.toast",
  uiDialogOpen: "gui.ui.dialog.open",
  uiDialogUpdate: "gui.ui.dialog.update",
  uiDialogClose: "gui.ui.dialog.close",
  windowFocused: "gui.windowFocused",
} as const;

/** GUIがサーバーへ返す、開いているダイアログの入力の変化 */
export const UI_DIALOG_CHANGE = "ui.dialog.change";

/** サーバー側で組み立てた、`niwa.*`のためのGUIの機能 */
export interface RemoteGuiNiwa {
  niwaApi: Pick<CreateNiwaApiDeps, "clipboard" | "sendNotification" | "openLinkExternal" | "ui"> & {
    openCommandTemplate(id: string): void;
  };
  /** GUIが居なければfalse */
  isWindowFocused(windowId: WindowId): Promise<boolean>;
  /** GUIから呼ばれる`ui.dialog.change` */
  handlers: Record<string, (params: unknown) => unknown>;
}

function fields(params: unknown): Record<string, unknown> {
  return typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {};
}

/**
 * サーバー側: `niwa.*`のGUIの機能を、attach中のGUIへの呼び出しで組み立てる。GUIが居なければ、画面に出す
 * ものは出さずにログへ残し、答えを待つもの（select・input・confirm・ダイアログ）は閉じられたものとして返す。
 * クリップボードを読む`niwa.clipboard.read`だけは答えようがないので失敗させる
 */
export function remoteGuiNiwa(call: GuiCall, log: (message: string) => void): RemoteGuiNiwa {
  /** 答えを待たない呼び出し。失敗はログへ残す */
  const tell = (method: string, params: unknown) => {
    call(method, params).catch((err: unknown) => {
      log(`${method}: ${err instanceof Error ? err.message : String(err)}`);
    });
  };
  /** 答えを待つ呼び出し。GUIが居なければ`closed`を返す */
  async function ask<T>(method: string, params: unknown, closed: T): Promise<T> {
    try {
      return (await call(method, params)) as T;
    } catch (err) {
      if (!(err instanceof GuiUnavailableError)) throw err;
      log(`${method}: ${err.message}`);
      return closed;
    }
  }

  let nextDialog = 0;
  /** 開いているダイアログの入力の変化を受ける先 */
  const dialogs = new Map<number, (values: UiFormValues, name: string) => void>();

  const ui: NiwaUiHost = {
    select: (request: NiwaUiSelectRequest) => ask(GUI_NIWA_METHODS.uiSelect, request, null),
    input: (request: NiwaUiInputRequest) => ask(GUI_NIWA_METHODS.uiInput, request, null),
    confirm: (request: NiwaUiConfirmRequest) => ask(GUI_NIWA_METHODS.uiConfirm, request, false),
    toast: (request: NiwaUiToastRequest) =>
      // JSONにInfinityは載らないので、閉じるまで出しておくものはnullで送る
      tell(GUI_NIWA_METHODS.uiToast, {
        ...request,
        duration: Number.isFinite(request.duration) ? request.duration : null,
      }),
    dialog(request): NiwaUiDialogControl {
      nextDialog += 1;
      const id = nextDialog;
      dialogs.set(id, request.onChange);
      const result = ask<NiwaUiDialogResult | null>(
        GUI_NIWA_METHODS.uiDialogOpen,
        { id, kind: request.kind, tree: request.tree },
        null,
      ).finally(() => dialogs.delete(id));
      return {
        result,
        update: (tree) => {
          if (dialogs.has(id)) tell(GUI_NIWA_METHODS.uiDialogUpdate, { id, tree });
        },
        close: () => {
          if (dialogs.has(id)) tell(GUI_NIWA_METHODS.uiDialogClose, { id });
        },
      };
    },
  };

  return {
    niwaApi: {
      clipboard: {
        read: () => call(GUI_NIWA_METHODS.clipboardRead, null) as Promise<string>,
        write: (text) => tell(GUI_NIWA_METHODS.clipboardWrite, { text }),
      },
      sendNotification: (opts: NiwaNotifyOptions) => tell(GUI_METHODS.notify, opts),
      openLinkExternal: (url) => tell(GUI_NIWA_METHODS.openUrl, { url }),
      openCommandTemplate: (id) => tell(GUI_NIWA_METHODS.commandTemplate, { id }),
      ui,
    },
    isWindowFocused: (windowId) => ask(GUI_NIWA_METHODS.windowFocused, { windowId }, false),
    handlers: {
      [UI_DIALOG_CHANGE]: (params) => {
        const p = fields(params);
        dialogs.get(p["id"] as number)?.(p["values"] as UiFormValues, p["name"] as string);
        return null;
      },
    },
  };
}

/**
 * GUI側: サーバーから回ってきた`niwa.*`の呼び出しに、手元の機能で答えるハンドラー。
 * `notify`はサーバーへ答える呼び出し（ダイアログの入力の変化を返す）
 */
export function guiNiwaHandlers(
  features: GuiNiwaFeatures,
  notify: (method: string, params: unknown) => void,
): Record<string, (params: unknown) => Promise<unknown>> {
  const dialogs = new Map<number, NiwaUiDialogControl>();
  return {
    [GUI_NIWA_METHODS.clipboardRead]: () => features.clipboard.read(),
    [GUI_NIWA_METHODS.clipboardWrite]: async (params) => {
      features.clipboard.write(fields(params)["text"] as string);
      return null;
    },
    [GUI_NIWA_METHODS.openUrl]: async (params) => {
      features.openLinkExternal(fields(params)["url"] as string);
      return null;
    },
    [GUI_NIWA_METHODS.commandTemplate]: async (params) => {
      features.openCommandTemplate(fields(params)["id"] as string);
      return null;
    },
    [GUI_NIWA_METHODS.uiSelect]: (params) => features.ui.select(params as NiwaUiSelectRequest),
    [GUI_NIWA_METHODS.uiInput]: (params) => features.ui.input(params as NiwaUiInputRequest),
    [GUI_NIWA_METHODS.uiConfirm]: (params) => features.ui.confirm(params as NiwaUiConfirmRequest),
    [GUI_NIWA_METHODS.uiToast]: async (params) => {
      const p = params as Omit<NiwaUiToastRequest, "duration"> & { duration: number | null };
      features.ui.toast({ ...p, duration: p.duration ?? Number.POSITIVE_INFINITY });
      return null;
    },
    [GUI_NIWA_METHODS.uiDialogOpen]: async (params) => {
      const p = fields(params);
      const id = p["id"] as number;
      const control = features.ui.dialog({
        kind: p["kind"] as NiwaUiDialogKind,
        tree: p["tree"] as UiElement,
        onChange: (values, name) => notify(UI_DIALOG_CHANGE, { id, values, name }),
      });
      dialogs.set(id, control);
      try {
        return await control.result;
      } finally {
        dialogs.delete(id);
      }
    },
    [GUI_NIWA_METHODS.uiDialogUpdate]: async (params) => {
      const p = fields(params);
      dialogs.get(p["id"] as number)?.update(p["tree"] as UiElement);
      return null;
    },
    [GUI_NIWA_METHODS.uiDialogClose]: async (params) => {
      dialogs.get(fields(params)["id"] as number)?.close();
      return null;
    },
    [GUI_NIWA_METHODS.windowFocused]: async (params) =>
      features.isWindowFocused(fields(params)["windowId"] as WindowId),
  };
}
